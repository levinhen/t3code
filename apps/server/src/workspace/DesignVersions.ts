// Versions of the HTML designs the user adjusts in the file panel. Checkpoints cannot serve here:
// a turn starts from the previous turn's checkpoint, so what the user set between two turns is in
// neither, and a folder without Git has none.
import {
  DesignVersionChange,
  DesignVersionId,
  type DesignVersionsApplyInput,
  type DesignVersionsApplyResult,
  DesignVersionsError,
  type DesignVersionsResult,
  type DesignVersionsSyncInput,
} from "@t3tools/contracts";
import { htmlDesignVariant } from "@t3tools/shared/htmlDesignVariants";
import { readHtmlTweaks, setHtmlTweakValues } from "@t3tools/shared/htmlTweaks";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as WorkspaceFileSystem from "./WorkspaceFileSystem.ts";

const MAX_VERSIONS_PER_FILE = 30;
const MAX_UNSEEN_MS = 90 * 24 * 60 * 60_000;
/** Changes of one kind this close together are one version: a round of sliding, an agent's edits. */
const SAME_VERSION_MS = { Controls: 5 * 60_000, Page: 30_000 };

interface VersionRow {
  readonly version_id: number;
  readonly change: string;
  readonly saved_at: number;
  readonly seen_at: number;
}

const ChangeJson = Schema.fromJsonString(DesignVersionChange);
const encodeChange = Schema.encodeEffect(ChangeJson);
const decodeChange = Schema.decodeEffect(ChangeJson);

const withoutTweakValues = (html: string) =>
  setHtmlTweakValues(
    html,
    Object.fromEntries(readHtmlTweaks(html).map(({ name }) => [name, ""] as const)),
  );

function changeBetween(before: string, after: string): DesignVersionChange {
  if (withoutTweakValues(before) !== withoutTweakValues(after)) return { _tag: "Page" };
  const values = new Map(readHtmlTweaks(before).map(({ name, value }) => [name, value]));
  return {
    _tag: "Controls",
    labels: readHtmlTweaks(after)
      .filter(({ name, value }) => values.get(name) !== value)
      .map(({ label }) => label),
  };
}

/** Both changes as one, or null when `later` starts a version of its own. */
function joinedChange(
  earlier: DesignVersionChange,
  later: DesignVersionChange,
  elapsedMs: number,
): DesignVersionChange | null {
  if (earlier._tag === "Page" && later._tag === "Page") {
    return elapsedMs < SAME_VERSION_MS.Page ? later : null;
  }
  if (earlier._tag === "Controls" && later._tag === "Controls") {
    return elapsedMs < SAME_VERSION_MS.Controls
      ? { _tag: "Controls", labels: [...new Set([...earlier.labels, ...later.labels])] }
      : null;
  }
  return null;
}

const failed = (reason: DesignVersionsError["reason"]) => (cause: unknown) =>
  new DesignVersionsError({ reason, cause });

export class DesignVersions extends Context.Service<
  DesignVersions,
  {
    /** Saves what the file holds now when it is new, and lists the file's versions. */
    readonly sync: (
      input: DesignVersionsSyncInput,
    ) => Effect.Effect<DesignVersionsResult, DesignVersionsError>;
    /** Writes a version or a variant to the file, after saving what the file held. */
    readonly apply: (
      input: DesignVersionsApplyInput,
    ) => Effect.Effect<DesignVersionsApplyResult, DesignVersionsError>;
  }
>()("t3/workspace/DesignVersions") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
  const paths = yield* Path.Path;
  const pathOf = (cwd: string, relativePath: string) => paths.resolve(cwd, relativePath);

  const read = Effect.fn("DesignVersions.read")(function* (cwd: string, relativePath: string) {
    const file = yield* files
      .readFile({ cwd, relativePath, allowMissing: true })
      .pipe(Effect.mapError(failed("read-failed")));
    if (file.exists === false) return null;
    if (file.truncated) return yield* new DesignVersionsError({ reason: "too-large" });
    return file.contents;
  });

  const record = Effect.fn("DesignVersions.record")(
    function* (path: string, contents: string, chosen?: DesignVersionChange) {
      const [latest] = yield* sql<VersionRow & { readonly contents: string }>`
        SELECT version_id, change, saved_at, seen_at, contents FROM fork_design_versions
        WHERE path = ${path} ORDER BY seen_at DESC LIMIT 1
      `;
      if (latest?.contents === contents) return;
      const clock = yield* Clock.currentTimeMillis;
      const now = latest === undefined ? clock : Math.max(clock, latest.seen_at + 1);
      const known = yield* sql`
        UPDATE fork_design_versions SET seen_at = ${now}
        WHERE path = ${path} AND contents = ${contents} RETURNING version_id
      `;
      if (known.length > 0) return;
      const change =
        chosen ??
        (latest === undefined
          ? ({ _tag: "First" } as const)
          : changeBetween(latest.contents, contents));
      // A version the user went back to stays as they found it.
      const joined =
        latest !== undefined && latest.saved_at === latest.seen_at
          ? joinedChange(yield* decodeChange(latest.change), change, now - latest.saved_at)
          : null;
      if (latest !== undefined && joined !== null) {
        yield* sql`
          UPDATE fork_design_versions
          SET contents = ${contents}, change = ${yield* encodeChange(joined)},
            saved_at = ${now}, seen_at = ${now}
          WHERE version_id = ${latest.version_id}
        `;
        return;
      }
      yield* sql`INSERT INTO fork_design_versions ${sql.insert({
        path,
        contents,
        change: yield* encodeChange(change),
        saved_at: now,
        seen_at: now,
      })}`;
      yield* sql`
        DELETE FROM fork_design_versions
        WHERE seen_at < ${now - MAX_UNSEEN_MS} OR (path = ${path} AND version_id NOT IN (
          SELECT version_id FROM fork_design_versions
          WHERE path = ${path} ORDER BY seen_at DESC LIMIT ${MAX_VERSIONS_PER_FILE}
        ))
      `;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.mapError(failed("unavailable"))),
  );

  const list = Effect.fn("DesignVersions.list")(
    function* (path: string) {
      const rows = yield* sql<VersionRow>`
      SELECT version_id, change, saved_at, seen_at FROM fork_design_versions
      WHERE path = ${path} ORDER BY version_id DESC
    `;
      const versions = yield* Effect.forEach(rows, (row) =>
        Effect.map(decodeChange(row.change), (change) => ({
          id: DesignVersionId.make(row.version_id),
          savedAt: DateTime.formatIso(DateTime.makeUnsafe(row.saved_at)),
          change,
        })),
      );
      const seen = Math.max(...rows.map((row) => row.seen_at));
      const current = rows.find((row) => row.seen_at === seen);
      return {
        versions,
        currentId: current === undefined ? null : DesignVersionId.make(current.version_id),
      };
    },
    Effect.mapError(failed("unavailable")),
  );

  const sync = Effect.fn("DesignVersions.sync")(function* (input: DesignVersionsSyncInput) {
    const path = pathOf(input.cwd, input.relativePath);
    const contents = yield* read(input.cwd, input.relativePath);
    if (contents === null) return { versions: [], currentId: null };
    if (readHtmlTweaks(contents).length === 0 && htmlDesignVariant(input.relativePath) === null) {
      const saved = yield* list(path);
      if (saved.versions.length === 0) return saved;
    }
    yield* record(path, contents);
    return yield* list(path);
  });

  const contentsOf = Effect.fn("DesignVersions.contentsOf")(function* ({
    cwd,
    relativePath,
    source,
  }: DesignVersionsApplyInput) {
    if (source._tag === "Variant") return yield* read(cwd, source.relativePath);
    const [version] = yield* sql<{ readonly contents: string }>`
      SELECT contents FROM fork_design_versions
      WHERE version_id = ${source.id} AND path = ${pathOf(cwd, relativePath)}
    `.pipe(Effect.mapError(failed("unavailable")));
    return version?.contents ?? null;
  });

  const apply = Effect.fn("DesignVersions.apply")(function* (input: DesignVersionsApplyInput) {
    const { cwd, relativePath, source } = input;
    const path = pathOf(cwd, relativePath);
    const contents = yield* contentsOf(input);
    if (contents === null) return yield* new DesignVersionsError({ reason: "missing" });
    const replaced = yield* read(cwd, relativePath);
    if (replaced !== null) yield* record(path, replaced);
    const written = yield* files
      .writeFile({ cwd, relativePath, contents })
      .pipe(Effect.mapError(failed("write-failed")));
    const variant = source._tag === "Variant" ? htmlDesignVariant(source.relativePath) : null;
    yield* record(
      path,
      contents,
      variant === null ? undefined : { _tag: "Variant", variant: variant.letter },
    );
    return { relativePath: written.relativePath, contents };
  });

  return DesignVersions.of({ sync, apply });
});

export const layer = Layer.effect(DesignVersions, make);
