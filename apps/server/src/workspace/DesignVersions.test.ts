import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as DesignVersions from "./DesignVersions.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "./WorkspaceFileSystem.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";

const layer = DesignVersions.layer.pipe(
  Layer.provide(WorkspaceFileSystem.layer),
  Layer.provide(
    Layer.succeed(
      KnownWorkspaces.KnownWorkspaces,
      KnownWorkspaces.KnownWorkspaces.of({
        contains: () => Effect.succeed(true),
        assertContains: () => Effect.void,
      }),
    ),
  ),
  Layer.provide(WorkspaceEntries.layer),
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-designs-" })),
  Layer.provideMerge(
    Layer.effectDiscard(runMigrations()).pipe(
      Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
    ),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const page = (radius: number, title = "Pricing", accent = "#336699") => `<style>:root {
  --radius: ${radius}px; /* tweak: Corners [0..40] */
  --accent: ${accent}; /* tweak: Accent */
}</style><h1>${title}</h1>`;

const openFolder = Effect.gen(function* () {
  const designs = yield* DesignVersions.DesignVersions;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-designs-" });
  const file = (name: string) => path.join(cwd, name);
  const sync = (relativePath = "pricing.html") => designs.sync({ cwd, relativePath });
  return {
    sync,
    /** What the file held when the user looked at it `minutes` after the last look. */
    see: (contents: string, minutes = 10) =>
      Effect.gen(function* () {
        yield* TestClock.adjust(`${minutes} minutes`);
        yield* fs.writeFileString(file("pricing.html"), contents);
        return yield* sync();
      }),
    write: (name: string, contents: string) => fs.writeFileString(file(name), contents),
    contents: (name = "pricing.html") => fs.readFileString(file(name)),
    apply: (source: Parameters<typeof designs.apply>[0]["source"]) =>
      designs.apply({ cwd, relativePath: "pricing.html", source }),
  };
});

const changesOf = ({ versions }: { readonly versions: ReadonlyArray<{ change: unknown }> }) =>
  versions.map(({ change }) => change);

it.layer(layer)("DesignVersions", (it) => {
  describe("sync", () => {
    it.effect("lists each state the user saw, saying what changed", () =>
      Effect.gen(function* () {
        const folder = yield* openFolder;
        yield* folder.see(page(8));
        yield* folder.see(page(12));
        const seen = yield* folder.see(page(12, "Plans"));
        expect(changesOf(seen)).toEqual([
          { _tag: "Page" },
          { _tag: "Controls", labels: ["Corners"] },
          { _tag: "First" },
        ]);
        expect(seen.currentId).toBe(seen.versions[0]?.id);
        expect(yield* folder.sync()).toEqual(seen);
      }),
    );

    it.effect("keeps one version for a round of adjusting, with every control it touched", () =>
      Effect.gen(function* () {
        const folder = yield* openFolder;
        yield* folder.see(page(8));
        yield* folder.see(page(12), 1);
        yield* folder.see(page(20), 1);
        const seen = yield* folder.see(page(20, "Pricing", "#112233"), 1);
        expect(changesOf(seen)).toEqual([
          { _tag: "Controls", labels: ["Corners", "Accent"] },
          { _tag: "First" },
        ]);
      }),
    );

    it.effect("joins an agent's quick edits, but not two answers a minute apart", () =>
      Effect.gen(function* () {
        const folder = yield* openFolder;
        yield* folder.see(page(8));
        yield* folder.see(page(8, "Half"));
        yield* folder.see(page(8, "Plans"), 0.2);
        expect(changesOf(yield* folder.sync())).toHaveLength(2);
        expect(changesOf(yield* folder.see(page(8, "Choose a plan"), 1))).toHaveLength(3);
      }),
    );

    it.effect("makes a version current again instead of saving it twice", () =>
      Effect.gen(function* () {
        const folder = yield* openFolder;
        const first = yield* folder.see(page(8));
        yield* folder.see(page(8, "Plans"));
        const back = yield* folder.see(page(8));
        expect(back.versions).toHaveLength(2);
        expect(back.currentId).toBe(first.currentId);
      }),
    );

    it.effect("never changes a version the user went back to", () =>
      Effect.gen(function* () {
        const folder = yield* openFolder;
        yield* folder.see(page(8));
        const adjusted = yield* folder.see(page(12));
        yield* folder.see(page(12, "Plans"));
        yield* folder.see(page(12), 1);
        const seen = yield* folder.see(page(16), 1);
        expect(seen.versions).toHaveLength(4);
        yield* folder.apply({ _tag: "Version", id: adjusted.currentId! });
        expect(yield* folder.contents()).toBe(page(12));
      }),
    );

    it.effect("ignores pages with no controls, until they have versions to keep", () =>
      Effect.gen(function* () {
        const folder = yield* openFolder;
        expect(yield* folder.see("<h1>Notes</h1>")).toEqual({ versions: [], currentId: null });
        yield* folder.see(page(8));
        expect(changesOf(yield* folder.see("<h1>Rewritten</h1>"))).toHaveLength(2);
      }),
    );

    it.effect("keeps versions of a variant, controls or not", () =>
      Effect.gen(function* () {
        const folder = yield* openFolder;
        yield* folder.write("pricing.a.html", "<h1>Plans</h1>");
        expect(changesOf(yield* folder.sync("pricing.a.html"))).toEqual([{ _tag: "First" }]);
      }),
    );

    it.effect("keeps the 30 versions seen last", () =>
      Effect.gen(function* () {
        const folder = yield* openFolder;
        const first = yield* folder.see(page(8));
        const second = yield* folder.see(page(8, "Second"));
        for (let index = 0; index < 28; index += 1) yield* folder.see(page(8, `Title ${index}`));
        yield* folder.apply({ _tag: "Version", id: first.currentId! });
        const { versions } = yield* folder.see(page(8, "Last"));
        expect(versions).toHaveLength(30);
        const ids = versions.map(({ id }) => id);
        expect(ids).toContain(first.currentId);
        expect(ids).not.toContain(second.currentId);
      }),
    );
  });

  describe("apply", () => {
    it.effect("saves what the file held before it writes a version", () =>
      Effect.gen(function* () {
        const folder = yield* openFolder;
        const first = yield* folder.see(page(8));
        yield* folder.write("pricing.html", page(8, "Never seen"));
        expect(yield* folder.apply({ _tag: "Version", id: first.currentId! })).toEqual({
          relativePath: "pricing.html",
          contents: page(8),
        });
        expect(yield* folder.contents()).toBe(page(8));
        const { versions, currentId } = yield* folder.sync();
        expect(currentId).toBe(first.currentId);
        yield* folder.apply({ _tag: "Version", id: versions[0]!.id });
        expect(yield* folder.contents()).toBe(page(8, "Never seen"));
      }),
    );

    it.effect("copies a variant to a page that is new or already there", () =>
      Effect.gen(function* () {
        const folder = yield* openFolder;
        yield* folder.write("pricing.a.html", page(4, "A"));
        yield* folder.write("pricing.b.html", page(4, "B"));
        yield* folder.apply({ _tag: "Variant", relativePath: "pricing.a.html" });
        expect(yield* folder.contents()).toBe(page(4, "A"));
        yield* folder.apply({ _tag: "Variant", relativePath: "pricing.b.html" });
        expect(yield* folder.contents()).toBe(page(4, "B"));
        expect(changesOf(yield* folder.sync())).toEqual([
          { _tag: "Variant", variant: "B" },
          { _tag: "Variant", variant: "A" },
        ]);
        expect(yield* folder.contents("pricing.a.html")).toBe(page(4, "A"));
      }),
    );

    it.effect("leaves the file alone when the source is gone, foreign or cut off", () =>
      Effect.gen(function* () {
        const folder = yield* openFolder;
        const other = yield* openFolder;
        const foreign = yield* other.see(page(8, "Other folder"));
        yield* folder.see(page(8));
        const reasonOf = (source: Parameters<typeof folder.apply>[0]) =>
          folder.apply(source).pipe(
            Effect.flip,
            Effect.map(({ reason }) => reason),
          );
        expect(yield* reasonOf({ _tag: "Version", id: foreign.currentId! })).toBe("missing");
        expect(yield* reasonOf({ _tag: "Variant", relativePath: "pricing.c.html" })).toBe(
          "missing",
        );
        yield* folder.write("pricing.a.html", page(8, "x".repeat(1024 * 1024)));
        expect(yield* reasonOf({ _tag: "Variant", relativePath: "pricing.a.html" })).toBe(
          "too-large",
        );
        expect(yield* folder.contents()).toBe(page(8));
      }),
    );
  });
});
