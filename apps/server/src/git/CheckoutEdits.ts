// Which threads wrote each uncommitted file, so an agent learns before it writes that a file holds
// somebody else's edits, and so a thread that moves to its own worktree takes only its own along.
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { FileWriteAttempt, FileWriteVerdict } from "@t3tools/provider-core/server/mcpSession";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { shellPathCandidates, shellWriteTargets, type WriteTarget } from "./shellWriteTargets.ts";

const EDIT_RETENTION_DAYS = 30;
const MAX_TARGETS = 100;
/** A turn has one stop; calls the agent sent together with the stopped one belong to it. */
const SAME_STOP_MS = 1_000;
/** Clocks and file systems round differently. */
const MTIME_SLACK_MS = 1_000;
/** A dev server runs for hours: a file changed meanwhile says nothing about who changed it. */
const MAX_ATTRIBUTING_COMMAND_MS = 10 * 60_000;
const LISTED_THREADS = 8;
const LISTED_FILES = 12;

export class CheckoutCarryError extends Schema.TaggedError<CheckoutCarryError>()(
  "CheckoutCarryError",
  { path: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not copy the uncommitted file '${this.path}' to the new worktree.`;
  }
}

export interface WriteAttempt extends FileWriteAttempt {
  readonly threadId: ThreadId;
}

interface Change {
  /** Relative to the checkout, as Git prints it. */
  readonly file: string;
  /** The file's blob in HEAD; empty when HEAD lacks it. A commit of the file changes it. */
  readonly head: string;
  readonly unmerged: boolean;
}

interface ClassifiedChange extends Change {
  readonly own: boolean;
  /** Changed while one of the thread's commands ran, and no thread is known to have written it. */
  readonly byOwnCommand: boolean;
  readonly others: ReadonlyArray<string>;
  readonly writtenAt: number | undefined;
}

interface CarriedFile extends Change {
  readonly copied: { readonly mtime: number; readonly size: string } | null;
}

export interface CarryPlan {
  readonly root: string;
  /** The commit the edits sit on, so the new worktree starts from it. */
  readonly commit: string;
  readonly files: ReadonlyArray<Change>;
  /** Files of this thread that stay, each with why. */
  readonly left: ReadonlyArray<{
    readonly file: string;
    readonly why: "shared" | "unsure" | "busy";
  }>;
}

export class CheckoutEdits extends Context.Service<
  CheckoutEdits,
  {
    /** Never fails: a check that cannot run allows the write. */
    readonly beforeWrite: (attempt: WriteAttempt) => Effect.Effect<FileWriteVerdict>;
    /** Records the files a finished file change or command wrote. */
    readonly recordTurnItem: (item: OrchestrationV2TurnItem) => Effect.Effect<void>;
    /** The uncommitted files a move of `threadId` out of `checkout` should take along. */
    readonly planCarry: (input: {
      readonly threadId: ThreadId;
      readonly checkout: string;
    }) => Effect.Effect<CarryPlan | null>;
    readonly copyInto: (
      plan: CarryPlan,
      worktreePath: string,
    ) => Effect.Effect<ReadonlyArray<CarriedFile>, CheckoutCarryError>;
    /** Takes the copied files out of the old checkout, except those changed since the copy. */
    readonly release: (input: {
      readonly threadId: ThreadId;
      readonly plan: CarryPlan;
      readonly carried: ReadonlyArray<CarriedFile>;
      readonly worktreePath: string;
    }) => Effect.Effect<void>;
  }
>()("t3/git/CheckoutEdits") {}

function parseChanges(output: string): ReadonlyArray<Change> {
  return output.split("\0").flatMap((record): ReadonlyArray<Change> => {
    const fields = record.split(" ");
    switch (fields[0]) {
      case "1":
        return [{ file: fields.slice(8).join(" "), head: blobOf(fields[6]), unmerged: false }];
      case "u":
        return [{ file: fields.slice(10).join(" "), head: blobOf(fields[8]), unmerged: true }];
      case "?":
        return [{ file: record.slice(2), head: "", unmerged: false }];
      default:
        return [];
    }
  });
}

const blobOf = (hash = "") => (/^0*$/.test(hash) ? "" : hash);

const quoted = (files: ReadonlyArray<string>) => {
  const listed = files.slice(0, LISTED_FILES).map((file) => `\`${file}\``);
  return `${listed.join(", ")}${files.length > LISTED_FILES ? ` and ${files.length - LISTED_FILES} more` : ""}`;
};

/** What the agent reads after its move: which edits came along, and which it must fetch itself. */
export function describeCarry(plan: CarryPlan, worktreePath: string): string {
  const leftBecause = (why: CarryPlan["left"][number]["why"]) =>
    plan.left.filter((entry) => entry.why === why).map(({ file }) => file);
  const shared = leftBecause("shared");
  const unsure = leftBecause("unsure");
  const busy = leftBecause("busy");
  return [
    ...(plan.files.length === 0
      ? []
      : [
          `Your uncommitted edits moved along, on top of the old checkout's commit ${plan.commit.slice(0, 10)}: ${quoted(plan.files.map(({ file }) => file))}.`,
        ]),
    ...(shared.length === 0
      ? []
      : [`Left in the old checkout, because others changed them too: ${quoted(shared)}.`]),
    ...(busy.length === 0
      ? []
      : [`Left there, because another agent of this thread still works there: ${quoted(busy)}.`]),
    ...(unsure.length === 0
      ? []
      : [
          `Left there, because T3 Code could not tell whether the current content is yours: ${quoted(unsure)}. Copy over what is.`,
        ]),
    `Edit files under ${worktreePath} now, not under ${plan.root}.`,
  ].join(" ");
}

interface ThreadRow {
  readonly parent: string | null;
  readonly relationship: string | null;
  readonly side_chat: number | null;
  readonly worktree_path: string | null;
  readonly workspace_root: string | null;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const lastStopAt = new Map<string, number>();
  const headByThread = new Map<string, string>();

  yield* sql`
    DELETE FROM fork_checkout_edits
    WHERE written_at < ${DateTime.formatIso(
      DateTime.subtract(yield* DateTime.now, { days: EDIT_RETENTION_DAYS }),
    )}
  `.pipe(Effect.ignoreCause({ log: true }));

  const readThread = (threadId: string) =>
    sql<ThreadRow>`
      SELECT
        json_extract(thread.payload_json, '$.lineage.parentThreadId') AS parent,
        json_extract(thread.payload_json, '$.lineage.relationshipToParent') AS relationship,
        json_extract(thread.payload_json, '$.lineage.sideChat') AS side_chat,
        json_extract(thread.payload_json, '$.worktreePath') AS worktree_path,
        project.workspace_root
      FROM orchestration_v2_projection_threads thread
      LEFT JOIN projection_projects project ON project.project_id = thread.project_id
      WHERE thread.thread_id = ${threadId}
    `.pipe(Effect.map((rows) => rows[0]));

  /** Subagents and side chats work for the thread that started them, so edits count as its own. */
  const headThread = Effect.fnUntraced(function* (threadId: string) {
    const known = headByThread.get(threadId);
    if (known !== undefined) return known;
    let head = threadId;
    for (let depth = 0; depth < 20; depth++) {
      const row = yield* readThread(head);
      if (row === undefined || row.parent === null) break;
      if (row.relationship !== "subagent" && row.side_chat !== 1) break;
      head = row.parent;
    }
    headByThread.set(threadId, head);
    return head;
  });

  const familyOf = Effect.fnUntraced(function* (head: string) {
    const rows = yield* sql<{
      readonly thread_id: string;
      readonly worktree_path: string | null;
      readonly running: number;
    }>`
      SELECT
        thread.thread_id,
        json_extract(thread.payload_json, '$.worktreePath') AS worktree_path,
        EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs run
          WHERE run.thread_id = thread.thread_id
            AND run.status IN ('preparing', 'starting', 'running', 'waiting')
        ) AS running
      FROM orchestration_v2_projection_threads thread
      WHERE CASE WHEN json_valid(thread.payload_json)
          THEN json_extract(thread.payload_json, '$.lineage.rootThreadId') END = (
        SELECT json_extract(payload_json, '$.lineage.rootThreadId')
        FROM orchestration_v2_projection_threads WHERE thread_id = ${head}
      )
    `;
    const members = yield* Effect.filter(rows, (row) =>
      Effect.map(headThread(row.thread_id), (rowHead) => rowHead === head),
    );
    return members.map((row) => ({
      threadId: row.thread_id,
      worktreePath: row.worktree_path,
      running: row.running === 1,
    }));
  });

  // Untraced from here to `classify`: small reads that share their operation's span.
  const canonical = (file: string): Effect.Effect<string> => {
    const folder = path.dirname(file);
    return fileSystem.realPath(folder).pipe(
      Effect.catch(() => (folder === file ? Effect.succeed(folder) : canonical(folder))),
      Effect.map((real) => path.join(real, path.basename(file))),
    );
  };

  const checkoutRoot = Effect.fnUntraced(function* (folder: string) {
    for (let current = folder; ; current = path.dirname(current)) {
      const found = yield* fileSystem
        .exists(path.join(current, ".git"))
        .pipe(Effect.orElseSucceed(() => false));
      if (found) return current;
      if (path.dirname(current) === current) return null;
    }
  });

  const modifiedAt = (file: string) =>
    fileSystem.stat(file).pipe(
      Effect.map((info) => ({
        mtime: Option.match(info.mtime, { onNone: () => 0, onSome: (at) => at.getTime() }),
        size: String(info.size),
        folder: info.type === "Directory",
      })),
      Effect.orElseSucceed(() => null),
    );

  const readChanges = (root: string, files: ReadonlyArray<string>, timeoutMs: number) =>
    git
      .execute({
        operation: "CheckoutEdits.readChanges",
        cwd: root,
        args: [
          "--literal-pathspecs",
          "status",
          "--porcelain=v2",
          "-z",
          "--no-renames",
          "--ignore-submodules=all",
          "--untracked-files=all",
          "--",
          ...files,
        ],
        env: { GIT_OPTIONAL_LOCKS: "0" },
        timeoutMs,
      })
      .pipe(Effect.map((result) => parseChanges(result.stdout)));

  const readHeadBlobs = (root: string, files: ReadonlyArray<string>) =>
    git
      .execute({
        operation: "CheckoutEdits.readHeadBlobs",
        cwd: root,
        args: ["--literal-pathspecs", "ls-tree", "-z", "HEAD", "--", ...files],
        allowNonZeroExit: true,
        timeoutMs: 5_000,
      })
      .pipe(
        Effect.map(
          (result) =>
            new Map(
              result.stdout.split("\0").flatMap((entry): ReadonlyArray<[string, string]> => {
                const [info = "", file] = entry.split("\t");
                return file === undefined ? [] : [[file, info.split(" ")[2] ?? ""]];
              }),
            ),
        ),
      );

  const writeRows = Effect.fnUntraced(function* (
    root: string,
    head: string,
    files: ReadonlyArray<Pick<Change, "file" | "head">>,
  ) {
    const writtenAt = DateTime.formatIso(yield* DateTime.now);
    yield* Effect.forEach(
      files,
      (change) => sql`
        INSERT INTO fork_checkout_edits (path, thread_id, head_blob, written_at)
        VALUES (${path.join(root, change.file)}, ${head}, ${change.head}, ${writtenAt})
        ON CONFLICT (path, thread_id) DO UPDATE SET
          head_blob = excluded.head_blob, written_at = excluded.written_at
      `,
      { discard: true },
    );
  });

  /** A clean file holds nobody's edits any more. */
  const forgetFiles = (root: string, files: ReadonlyArray<string>) =>
    files.length === 0
      ? Effect.void
      : sql`
          DELETE FROM fork_checkout_edits
          WHERE path IN ${sql.in(files.map((file) => path.join(root, file)))}
        `.pipe(Effect.asVoid);

  const commandTimes = Effect.fnUntraced(function* (head: string, since: number) {
    const members = yield* familyOf(head);
    if (members.length === 0) return [];
    const rows = yield* sql<{ readonly started: string | null; readonly completed: string | null }>`
      SELECT
        json_extract(payload_json, '$.startedAt') AS started,
        json_extract(payload_json, '$.completedAt') AS completed
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id IN ${sql.in(members.map(({ threadId }) => threadId))}
        AND type = 'command_execution'
        AND status IN ('completed', 'failed')
        AND updated_at >= ${DateTime.formatIso(DateTime.makeUnsafe(since - MTIME_SLACK_MS))}
    `;
    return rows.flatMap(({ started, completed }) => {
      if (started === null || completed === null) return [];
      const from = Date.parse(started);
      const to = Date.parse(completed);
      return to - from > MAX_ATTRIBUTING_COMMAND_MS ? [] : [{ from, to }];
    });
  });

  /**
   * On the design page the app writes the pages for the user, so nobody is recorded for that. The
   * screens of a set are its subs' designs, all in the set's folder.
   */
  const designFoldersOf = Effect.fnUntraced(function* (head: string) {
    const designs = yield* sql<{ readonly folder: string }>`
      SELECT folder FROM fork_designs WHERE thread_id = ${head}
      UNION ALL SELECT folder FROM fork_design_boards WHERE thread_id = ${head}
    `;
    if (designs.length === 0) return [];
    const thread = yield* readThread(head);
    const cwd = thread?.worktree_path ?? thread?.workspace_root ?? null;
    if (cwd === null) return [];
    return yield* Effect.forEach(designs, ({ folder }) =>
      Effect.map(canonical(path.join(cwd, folder)), (resolved) => resolved + path.sep),
    );
  });

  const classify = Effect.fnUntraced(function* (
    root: string,
    head: string,
    changes: ReadonlyArray<Change>,
  ): Effect.fn.Return<ReadonlyArray<ClassifiedChange>, SqlError.SqlError> {
    const rows = yield* Effect.forEach(
      Arr.chunksOf(changes, 500),
      (chunk) =>
        sql<{
          readonly path: string;
          readonly thread_id: string;
          readonly head_blob: string;
          readonly written_at: string;
        }>`
          SELECT path, thread_id, head_blob, written_at FROM fork_checkout_edits
          WHERE path IN ${sql.in(chunk.map(({ file }) => path.join(root, file)))}
        `,
    );
    const rowsByPath = Map.groupBy(rows.flat(), (row) => row.path);
    const designFolders = changes.length === 0 ? [] : yield* designFoldersOf(head);
    const classified = changes.map((change) => {
      // An edit made before the file's last commit is in that commit.
      const writers = (rowsByPath.get(path.join(root, change.file)) ?? []).filter(
        (row) => row.head_blob === change.head,
      );
      const own = writers.find((row) => row.thread_id === head);
      const fullPath = path.join(root, change.file);
      const designed = designFolders.some((folder) => fullPath.startsWith(folder));
      return {
        ...change,
        own: own !== undefined || designed,
        byOwnCommand: false,
        others: writers.flatMap((row) => (row.thread_id === head ? [] : [row.thread_id])),
        writtenAt: designed
          ? Number.POSITIVE_INFINITY
          : own === undefined
            ? undefined
            : Date.parse(own.written_at),
      };
    });
    const unknown = classified
      .filter((change) => !change.own && change.others.length === 0)
      .slice(0, MAX_TARGETS);
    const times = yield* Effect.forEach(
      unknown,
      (change) =>
        Effect.map(modifiedAt(path.join(root, change.file)), (info) =>
          info === null ? [] : [{ file: change.file, mtime: info.mtime }],
        ),
      { concurrency: 2 },
    ).pipe(Effect.map((found) => found.flat()));
    if (times.length === 0) return classified;
    const commands = yield* commandTimes(head, Math.min(...times.map(({ mtime }) => mtime)));
    const byCommand = new Set(
      times.flatMap(({ file, mtime }) =>
        commands.some(
          ({ from, to }) => mtime >= from - MTIME_SLACK_MS && mtime <= to + MTIME_SLACK_MS,
        )
          ? [file]
          : [],
      ),
    );
    return classified.map((change) =>
      byCommand.has(change.file) ? { ...change, byOwnCommand: true } : change,
    );
  });

  const isForeign = (change: ClassifiedChange) =>
    change.others.length > 0 || (!change.own && !change.byOwnCommand);

  /** The user's latest message, or another agent's; wakes and continuations belong to its turn. */
  const turnKey = (threadId: string) =>
    sql<{ readonly run_id: string }>`
      SELECT run.run_id
      FROM orchestration_v2_projection_runs run
      JOIN orchestration_v2_projection_messages message
        ON message.message_id = json_extract(run.payload_json, '$.userMessageId')
      WHERE run.thread_id = ${threadId}
        AND json_extract(run.payload_json, '$.startedAt') IS NOT NULL
        AND (
          json_extract(message.payload_json, '$.creationSource') = 'mcp'
          OR (
            json_extract(message.payload_json, '$.createdBy') = 'user'
            AND json_extract(message.payload_json, '$.creationSource') IS NOT 'server'
          )
        )
      ORDER BY run.ordinal DESC
      LIMIT 1
    `.pipe(Effect.map((rows) => rows[0]?.run_id ?? "none"));

  /** Spends the turn's one stop. `again` is a call sent together with the one that spent it. */
  const takeStop = Effect.fnUntraced(function* (threadId: string) {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const key = yield* turnKey(threadId);
    const [stop] = yield* sql<{ readonly turn_key: string }>`
      SELECT turn_key FROM fork_checkout_stops WHERE thread_id = ${threadId}
    `;
    if (stop?.turn_key === key) {
      if (nowMs - (lastStopAt.get(threadId) ?? 0) > SAME_STOP_MS) return "spent" as const;
      lastStopAt.set(threadId, nowMs);
      return "again" as const;
    }
    lastStopAt.set(threadId, nowMs);
    yield* sql`
      INSERT INTO fork_checkout_stops (thread_id, turn_key, stopped_at)
      VALUES (${threadId}, ${key}, ${DateTime.formatIso(now)})
      ON CONFLICT (thread_id) DO UPDATE SET
        turn_key = excluded.turn_key, stopped_at = excluded.stopped_at
    `;
    return "first" as const;
  });

  const describeThreads = Effect.fnUntraced(function* (threadIds: ReadonlyArray<string>) {
    const rows =
      threadIds.length === 0
        ? []
        : yield* sql<{
            readonly thread_id: string;
            readonly title: string;
            readonly running: number;
          }>`
            SELECT thread.thread_id, thread.title, EXISTS (
              SELECT 1 FROM orchestration_v2_projection_runs run
              WHERE run.thread_id = thread.thread_id
                AND run.status IN ('preparing', 'starting', 'running', 'waiting')
            ) AS running
            FROM orchestration_v2_projection_threads thread
            WHERE thread.thread_id IN ${sql.in(threadIds)}
          `;
    const byId = new Map(rows.map((row) => [row.thread_id, row]));
    return (threadId: string) => {
      const row = byId.get(threadId);
      return row === undefined
        ? `a deleted thread (${threadId})`
        : `"${row.title}" (${row.running === 1 ? "working now" : "not working now"}, thread ${threadId})`;
    };
  });

  const listForeign = Effect.fnUntraced(function* (changes: ReadonlyArray<ClassifiedChange>) {
    const byThread = new Map<string, Array<string>>();
    for (const change of changes) {
      for (const threadId of change.others) {
        byThread.set(threadId, [...(byThread.get(threadId) ?? []), change.file]);
      }
    }
    const describe = yield* describeThreads([...byThread.keys()].slice(0, LISTED_THREADS));
    const unknown = changes.filter((change) => change.others.length === 0);
    return [
      ...[...byThread]
        .slice(0, LISTED_THREADS)
        .map(([threadId, files]) => `- ${describe(threadId)}: ${quoted(files)}`),
      ...(byThread.size > LISTED_THREADS
        ? [`- ${byThread.size - LISTED_THREADS} more threads`]
        : []),
      ...(unknown.length === 0
        ? []
        : [
            `- unknown source (the user, or a command T3 Code did not trace): ${quoted(unknown.map(({ file }) => file))}`,
          ]),
    ].join("\n");
  });

  /** Moving helps only from the project's own checkout, or a repository inside its folder. */
  const canMove = Effect.fnUntraced(function* (thread: ThreadRow | undefined, root: string) {
    if (thread === undefined || thread.worktree_path !== null || thread.workspace_root === null) {
      return false;
    }
    const workspace = yield* canonical(thread.workspace_root);
    return (
      root === workspace ||
      root.startsWith(workspace + path.sep) ||
      (yield* checkoutRoot(workspace)) === root
    );
  });

  const locate = Effect.fnUntraced(function* (targets: ReadonlyArray<WriteTarget>) {
    const located = yield* Effect.forEach(
      targets.slice(0, MAX_TARGETS),
      Effect.fnUntraced(function* (target) {
        const file = yield* canonical(target.path);
        const info = target.scope === "file" ? yield* modifiedAt(file) : null;
        // `cp a.ts folder` names the folder, but writes one file in it.
        if (info?.folder === true) return [];
        const root = yield* checkoutRoot(target.scope === "file" ? path.dirname(file) : file);
        if (root === null) return [];
        const relative = path.relative(root, file);
        return [
          {
            root,
            exists: info !== null,
            scope: target.scope,
            file: target.scope === "checkout" || relative === "" ? "." : relative,
          },
        ];
      }),
      { concurrency: 2 },
    );
    return Map.groupBy(located.flat(), (target) => target.root);
  });

  const check = Effect.fnUntraced(function* (attempt: WriteAttempt) {
    const named = (attempt.files ?? []).map((file): WriteTarget => ({
      path: path.resolve(attempt.cwd, file),
      scope: "file",
    }));
    const written =
      attempt.command === undefined
        ? []
        : shellWriteTargets(attempt.command, { cwd: attempt.cwd, home, path });
    if (named.length + written.length === 0) return { type: "allow" } as const;
    const byRoot = yield* locate([...named, ...written]);
    if (byRoot.size === 0) return { type: "allow" } as const;

    const head = yield* headThread(attempt.threadId);
    let foreign:
      | { readonly root: string; readonly changes: ReadonlyArray<ClassifiedChange> }
      | undefined;
    const claims: Array<Effect.Effect<void, SqlError.SqlError>> = [];
    for (const [root, targets] of byRoot) {
      const files = targets.map(({ file }) => file);
      // Only a tool that names its file surely writes it; a command's files are recorded after.
      const claimed = attempt.files === undefined ? [] : files;
      const [changes, blobs] = yield* Effect.all(
        [
          readChanges(root, files, 5_000),
          claimed.length === 0
            ? Effect.succeed(new Map<string, string>())
            : readHeadBlobs(root, claimed),
        ],
        { concurrency: 2 },
      );
      const classified = yield* classify(root, head, changes);
      const colliding = classified.filter(isForeign);
      if (colliding.length > 0) foreign ??= { root, changes: colliding };
      const dirty = new Set(changes.map(({ file }) => file));
      claims.push(
        forgetFiles(
          root,
          claimed.filter((file) => !dirty.has(file)),
        ),
        writeRows(
          root,
          head,
          claimed.map((file) => ({
            file,
            head: changes.find((change) => change.file === file)?.head ?? blobs.get(file) ?? "",
          })),
        ),
      );
    }
    const claim = Effect.all(claims, { discard: true });
    if (foreign === undefined) {
      yield* claim;
      return { type: "allow" } as const;
    }

    const { root, changes } = foreign;
    const thread = yield* readThread(attempt.threadId);
    const movable = yield* canMove(thread, root);
    const byThreads = changes.filter((change) => change.others.length > 0);
    // Without a way to move, unknown edits are most likely this thread's own or the user's wish.
    if (!movable && byThreads.length === 0) {
      yield* claim;
      return { type: "allow" } as const;
    }
    const stop = yield* takeStop(attempt.threadId);
    const files = quoted((movable ? changes : byThreads).map(({ file }) => file));
    if (!movable) {
      yield* claim;
      return stop === "first"
        ? ({
            type: "note",
            message: `This write touches uncommitted edits of other threads in ${root}:\n${yield* listForeign(byThreads)}\nKeep their edits: change only what your task needs, and do not revert or commit their lines.`,
          } as const)
        : ({ type: "allow" } as const);
    }
    if (stop === "spent") {
      yield* claim;
      return { type: "allow" } as const;
    }
    if (stop === "again") {
      return {
        type: "refuse",
        message: `T3 Code also stopped this write, sent with the one before: ${files} holds uncommitted edits that are not yours. Decide as described there.`,
      } as const;
    }
    const all = yield* readChanges(root, [], 3_000).pipe(
      Effect.flatMap((everything) => classify(root, head, everything)),
      Effect.map((everything) => everything.filter(isForeign)),
      Effect.catchCause(() => Effect.succeed(changes)),
    );
    const inSubagent = attempt.inSubagent === true || thread?.relationship === "subagent";
    return {
      type: "refuse",
      message: `T3 Code stopped this write before it ran: ${files} holds uncommitted edits that this thread did not make.
Uncommitted files of others in ${root}:
${yield* listForeign(all.length === 0 ? changes : all)}
${
  inSubagent
    ? "If your task does not build on those edits, stop here and report this to the agent that started you: it can move the thread to a worktree of its own."
    : "If your task does not build on those edits, call `t3_worktree_handoff` with {} now: you continue in a worktree of your own, and the uncommitted files only you changed move with you."
} If it does build on them, or they are yours after all, repeat the call. This is the only stop until the next user message, so keep clear of the other files listed.`,
    } as const;
  });

  const beforeWrite: CheckoutEdits["Service"]["beforeWrite"] = Effect.fn(
    "CheckoutEdits.beforeWrite",
  )(function* (attempt) {
    return yield* check(attempt).pipe(
      Effect.timeout("8 seconds"),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not check a write for other threads' edits.", {
          threadId: attempt.threadId,
          cause,
        }).pipe(Effect.as({ type: "allow" } as const)),
      ),
    );
  });

  const recordFiles = Effect.fnUntraced(function* (
    threadId: ThreadId,
    files: ReadonlyArray<string>,
  ) {
    if (files.length === 0) return;
    const head = yield* headThread(threadId);
    const byRoot = yield* locate(files.map((file) => ({ path: file, scope: "file" as const })));
    for (const [root, targets] of byRoot) {
      const names = targets.map(({ file }) => file);
      const changes = yield* readChanges(root, names, 10_000);
      const dirty = new Set(changes.map(({ file }) => file));
      yield* forgetFiles(
        root,
        names.filter((file) => !dirty.has(file)),
      );
      yield* writeRows(root, head, changes);
    }
  });

  /** Commands name far more files than they write, so only those changed while it ran count. */
  const filesWrittenBy = Effect.fnUntraced(function* (
    command: string,
    cwd: string,
    from: number,
    to: number,
  ) {
    const targets = shellWriteTargets(command, { cwd, home, path }).flatMap((target) =>
      target.scope === "file" ? [target.path] : [],
    );
    const candidates = new Set([...targets, ...shellPathCandidates(command, { cwd, home, path })]);
    const written = yield* Effect.forEach(
      candidates,
      (file) =>
        Effect.map(modifiedAt(file), (info) =>
          info !== null &&
          !info.folder &&
          info.mtime >= from - MTIME_SLACK_MS &&
          info.mtime <= to + MTIME_SLACK_MS
            ? [file]
            : [],
        ),
      { concurrency: 2 },
    );
    return written.flat();
  });

  const recordTurnItem: CheckoutEdits["Service"]["recordTurnItem"] = Effect.fn(
    "CheckoutEdits.recordTurnItem",
  )(function* (item) {
    yield* Effect.gen(function* () {
      if (item.type !== "file_change" && item.type !== "command_execution") return;
      const thread = yield* readThread(item.threadId);
      const cwd = thread?.worktree_path ?? thread?.workspace_root ?? null;
      if (cwd === null) return;
      if (item.type === "file_change") {
        const names = [
          item.fileName,
          ...(item.changes ?? []).flatMap((change) => [
            change.path,
            ...(change.oldPath === undefined ? [] : [change.oldPath]),
          ]),
        ];
        yield* recordFiles(item.threadId, [
          ...new Set(names.map((name) => path.resolve(cwd, name))),
        ]);
        return;
      }
      if (item.startedAt === null || item.completedAt === null) return;
      yield* recordFiles(
        item.threadId,
        yield* filesWrittenBy(
          item.input,
          cwd,
          DateTime.toEpochMillis(item.startedAt),
          DateTime.toEpochMillis(item.completedAt),
        ),
      );
    }).pipe(
      Effect.timeout("20 seconds"),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not record the files a turn item wrote.", {
          threadId: item.threadId,
          cause,
        }),
      ),
    );
  });

  const planCarry: CheckoutEdits["Service"]["planCarry"] = Effect.fn("CheckoutEdits.planCarry")(
    function* ({ threadId, checkout }) {
      return yield* Effect.gen(function* () {
        const root = yield* checkoutRoot(yield* canonical(checkout));
        if (root === null) return null;
        const head = yield* headThread(threadId);
        const changes = yield* classify(root, head, yield* readChanges(root, [], 20_000));
        const mine = changes.filter((change) => change.own || change.byOwnCommand);
        if (mine.length === 0) return null;
        const members = yield* familyOf(head);
        const busy = members.some(
          (member) =>
            member.threadId !== threadId && member.running && member.worktreePath === null,
        );
        const files: Array<Change> = [];
        const left: Array<CarryPlan["left"][number]> = [];
        for (const change of mine) {
          const { file } = change;
          const info = yield* modifiedAt(path.join(root, file));
          const changedSince =
            info !== null && info.mtime > (change.writtenAt ?? 0) + 5 * MTIME_SLACK_MS;
          if (change.others.length > 0) left.push({ file, why: "shared" });
          else if (busy) left.push({ file, why: "busy" });
          else if (!change.own || change.unmerged || changedSince) {
            left.push({ file, why: "unsure" });
          } else files.push({ file, head: change.head, unmerged: false });
        }
        const commit = yield* git.execute({
          operation: "CheckoutEdits.readHeadCommit",
          cwd: root,
          args: ["rev-parse", "--verify", "HEAD"],
        });
        return { root, commit: commit.stdout.trim(), files, left };
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not work out which edits move with the thread.", {
            threadId,
            cause,
          }).pipe(Effect.as(null)),
        ),
      );
    },
  );

  const copyInto: CheckoutEdits["Service"]["copyInto"] = Effect.fn("CheckoutEdits.copyInto")(
    function* (plan, worktreePath) {
      const target = (yield* checkoutRoot(yield* canonical(worktreePath))) ?? worktreePath;
      return yield* Effect.forEach(
        plan.files,
        Effect.fnUntraced(
          function* (change) {
            const from = path.join(plan.root, change.file);
            const to = path.join(target, change.file);
            const link = yield* fileSystem.readLink(from).pipe(Effect.option);
            const info = yield* modifiedAt(from);
            yield* fileSystem.remove(to, { force: true });
            if (Option.isSome(link)) {
              yield* fileSystem.makeDirectory(path.dirname(to), { recursive: true });
              yield* fileSystem.symlink(link.value, to);
            } else if (info !== null) {
              yield* fileSystem.makeDirectory(path.dirname(to), { recursive: true });
              yield* fileSystem.copyFile(from, to);
            }
            return {
              ...change,
              copied: info === null ? null : { mtime: info.mtime, size: info.size },
            };
          },
          (copy, change) =>
            Effect.mapError(copy, (cause) => new CheckoutCarryError({ path: change.file, cause })),
        ),
      );
    },
  );

  const release: CheckoutEdits["Service"]["release"] = Effect.fn("CheckoutEdits.release")(
    function* ({ threadId, plan, carried, worktreePath }) {
      yield* Effect.gen(function* () {
        const { root } = plan;
        const target = (yield* checkoutRoot(yield* canonical(worktreePath))) ?? worktreePath;
        const head = yield* headThread(threadId);
        const names = carried.map(({ file }) => file);
        const now = new Map(
          (yield* readChanges(root, names, 20_000)).map((change) => [change.file, change]),
        );
        const unchanged = yield* Effect.filter(carried, (entry) =>
          Effect.map(modifiedAt(path.join(root, entry.file)), (info) =>
            now.get(entry.file)?.head !== entry.head
              ? false
              : entry.copied === null
                ? info === null
                : info?.mtime === entry.copied.mtime && info.size === entry.copied.size,
          ),
        );
        const tracked = unchanged.flatMap(({ file, head: blob }) => (blob === "" ? [] : [file]));
        const added = unchanged.flatMap(({ file, head: blob }) => (blob === "" ? [file] : []));
        if (tracked.length > 0) {
          yield* git.execute({
            operation: "CheckoutEdits.restoreCarried",
            cwd: root,
            args: [
              "--literal-pathspecs",
              "restore",
              "--staged",
              "--worktree",
              "--source=HEAD",
              "--",
              ...tracked,
            ],
          });
        }
        if (added.length > 0) {
          yield* git.execute({
            operation: "CheckoutEdits.unstageCarried",
            cwd: root,
            args: [
              "--literal-pathspecs",
              "rm",
              "-q",
              "--cached",
              "--ignore-unmatch",
              "--",
              ...added,
            ],
          });
          yield* Effect.forEach(added, (file) =>
            fileSystem.remove(path.join(root, file), { force: true }),
          );
        }
        yield* forgetFiles(
          root,
          unchanged.map(({ file }) => file),
        );
        yield* writeRows(target, head, carried);
        if (unchanged.length < carried.length) {
          yield* Effect.logInfo("Left carried files that changed again in the old checkout.", {
            threadId,
            count: carried.length - unchanged.length,
          });
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not clear carried files from the old checkout.", {
            threadId,
            cause,
          }),
        ),
      );
    },
  );

  return CheckoutEdits.of({ beforeWrite, recordTurnItem, planCarry, copyInto, release });
});

export const layer = Layer.effect(CheckoutEdits, make);
