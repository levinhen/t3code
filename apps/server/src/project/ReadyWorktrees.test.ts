// oxlint-disable effecttsgo/node-builtin-import -- Fixtures drive git directly and read files back.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { Project, ProjectScript } from "@t3tools/contracts/project";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ReadyWorktrees from "./ReadyWorktrees.ts";
import * as WorktreePrewarm from "./WorktreePrewarm.ts";

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.test",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.test",
    },
  }).trim();

const write = (file: string, contents: string) => {
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(file, contents);
};
const read = (file: string) => (NodeFS.existsSync(file) ? NodeFS.readFileSync(file, "utf8") : null);

const generator = (counter: string) =>
  `echo run >> '${counter}'; for f in protos/*.proto; do n=$(basename "$f" .proto); mkdir -p gen; cp "$f" "gen/$n.pb.go"; done`;

const fixture = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const root = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "ready-worktrees-" }),
  );
  const repo = NodePath.join(root, "repo");
  const counter = NodePath.join(root, "runs");
  const hookLog = NodePath.join(root, "hooks");
  NodeFS.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  // A local hooks folder, so the machine's global hooks never run here.
  const hooks = NodePath.join(root, "git-hooks");
  write(NodePath.join(hooks, "post-checkout"), `#!/bin/sh\necho "$PWD $3" >> '${hookLog}'\n`);
  NodeFS.chmodSync(NodePath.join(hooks, "post-checkout"), 0o755);
  git(repo, "config", "core.hooksPath", hooks);
  write(NodePath.join(repo, ".gitignore"), "*.pb.go\n");
  write(NodePath.join(repo, "protos", "a.proto"), "message A {}\n");
  write(NodePath.join(repo, "main.go"), "package main\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "initial");
  const script: ProjectScript = {
    id: "proto",
    name: "Generate protos",
    command: generator(counter),
    icon: "build",
    runOnWorktreeCreate: false,
    async: false,
    prewarm: { outputs: ["**/*.pb.go"], inputs: ["protos/**"] },
  };
  const project: Project = {
    id: ProjectId.make("project"),
    title: "Project",
    workspaceRoot: repo,
    defaultModelSelection: null,
    scripts: [script],
    createdAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:00:00.000Z",
    deletedAt: null,
  };
  const runs = () => (read(counter) ?? "").split("\n").filter(Boolean).length;
  const hookRuns = () => (read(hookLog) ?? "").split("\n").filter(Boolean);
  return { repo, project, runs, hookRuns };
});

const layerFor = (project: Project) =>
  Layer.effect(ReadyWorktrees.ReadyWorktrees, ReadyWorktrees.make(Effect.succeed([project]))).pipe(
    Layer.provideMerge(WorktreePrewarm.layer),
    Layer.provideMerge(GitVcsDriver.layer),
    Layer.provideMerge(ServerSettings.ServerSettingsService.layerTest({ readyWorktrees: 1 })),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-ready-worktrees-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const readyEntries = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const rootDir = NodePath.join(config.stateDir, "ready-worktrees");
  if (!NodeFS.existsSync(rootDir)) return [];
  return NodeFS.readdirSync(rootDir).flatMap((store) =>
    NodeFS.readdirSync(NodePath.join(rootDir, store))
      .filter((name) => name.startsWith("ready-"))
      .map((name) => NodePath.join(rootDir, store, name)),
  );
});

/** Each worktree's path mapped to its lock reason, or null when it is not locked. */
const locks = (repo: string) => {
  const result = new Map<string, string | null>();
  let current: string | null = null;
  for (const line of git(repo, "worktree", "list", "--porcelain").split("\n")) {
    if (line.startsWith("worktree ")) {
      current = line.slice("worktree ".length);
      result.set(current, null);
    } else if (line.startsWith("locked") && current !== null) {
      result.set(current, line.slice("locked".length).trim());
    }
  }
  return result;
};

const launch = (project: Project, branch: string, refName = "main") =>
  Effect.gen(function* () {
    const ready = yield* ReadyWorktrees.ReadyWorktrees;
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const take = yield* ready.takeFor(project);
    assert.isDefined(take);
    let taken = false;
    const created = yield* driver.createWorktree(
      { cwd: project.workspaceRoot, refName, newRefName: branch, baseRefName: refName, path: null },
      {
        readyWorktree: (input) =>
          take!(input).pipe(
            Effect.tap((ok) =>
              Effect.sync(() => {
                taken = ok;
              }),
            ),
          ),
      },
    );
    return { path: created.worktree.path, taken };
  });

const fillForThread = (project: Project, worktreePath: string) =>
  Effect.gen(function* () {
    const prewarm = yield* WorktreePrewarm.WorktreePrewarm;
    const prepared = yield* prewarm.forWorktree({
      project,
      worktreePath,
      fresh: true,
      allowCommand: true,
    });
    assert.isNotNull(prepared);
    return yield* prepared!.run;
  });

describe("ReadyWorktrees", () => {
  it.live("hands a thread a worktree that is already checked out and filled", () =>
    Effect.gen(function* () {
      const { repo, project, runs, hookRuns } = yield* fixture;
      yield* Effect.gen(function* () {
        const ready = yield* ReadyWorktrees.ReadyWorktrees;
        yield* ready.maintain;
        const [entry] = yield* readyEntries;
        assert.isDefined(entry);
        assert.strictEqual(locks(repo).get(entry!), "t3-ready");
        assert.strictEqual(git(entry!, "rev-parse", "HEAD"), git(repo, "rev-parse", "main"));
        assert.strictEqual(read(NodePath.join(entry!, "gen", "a.pb.go")), "message A {}\n");
        assert.strictEqual(runs(), 1);
        const hooksBefore = hookRuns().length;

        const thread = yield* launch(project, "feature");
        assert.isTrue(thread.taken);
        assert.isFalse(NodeFS.existsSync(entry!));
        assert.strictEqual(git(thread.path, "rev-parse", "--abbrev-ref", "HEAD"), "feature");
        assert.strictEqual(read(NodePath.join(thread.path, "main.go")), "package main\n");
        // The launch's own lock is gone once the worktree is returned, as with `worktree add`.
        assert.isNull(locks(repo).get(thread.path));
        // The branch checkout runs the repository's hooks in the thread's worktree.
        assert.deepStrictEqual(hookRuns().slice(hooksBefore), [`${thread.path} 1`]);

        const filled = yield* fillForThread(project, thread.path);
        assert.strictEqual(filled.status, "applied");
        assert.strictEqual(filled.detail, "kept from the ready worktree");
        assert.strictEqual(read(NodePath.join(thread.path, "gen", "a.pb.go")), "message A {}\n");
        assert.strictEqual(runs(), 1);

        // The next pass replaces the one taken, from the snapshot the first one used.
        yield* ready.maintain;
        const next = yield* readyEntries;
        assert.strictEqual(next.length, 1);
        assert.notStrictEqual(next[0], entry);
        assert.strictEqual(runs(), 1);
      }).pipe(Effect.provide(layerFor(project)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("replaces the ready outputs when the thread starts from other inputs", () =>
    Effect.gen(function* () {
      const { repo, project, runs } = yield* fixture;
      git(repo, "checkout", "-q", "-b", "other");
      write(NodePath.join(repo, "protos", "b.proto"), "message B {}\n");
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "protocol");
      git(repo, "checkout", "-q", "main");
      yield* Effect.gen(function* () {
        const ready = yield* ReadyWorktrees.ReadyWorktrees;
        yield* ready.maintain;
        assert.strictEqual(runs(), 1);

        const thread = yield* launch(project, "feature", "other");
        assert.isTrue(thread.taken);
        const filled = yield* fillForThread(project, thread.path);
        assert.strictEqual(filled.status, "applied");
        assert.notStrictEqual(filled.detail, "kept from the ready worktree");
        assert.strictEqual(read(NodePath.join(thread.path, "gen", "b.pb.go")), "message B {}\n");
        assert.strictEqual(runs(), 2);
      }).pipe(Effect.provide(layerFor(project)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("moves ready worktrees to the base's new commits and removes them when off", () =>
    Effect.gen(function* () {
      const { repo, project, runs, hookRuns } = yield* fixture;
      yield* Effect.gen(function* () {
        const ready = yield* ReadyWorktrees.ReadyWorktrees;
        yield* ready.maintain;
        const [entry] = yield* readyEntries;
        const hooksBefore = hookRuns().length;

        git(repo, "rm", "-q", "protos/a.proto");
        write(NodePath.join(repo, "protos", "c.proto"), "message C {}\n");
        git(repo, "add", ".");
        git(repo, "commit", "-q", "-m", "protocol");
        yield* ready.maintain;
        assert.deepStrictEqual(yield* readyEntries, [entry]);
        assert.strictEqual(git(entry!, "rev-parse", "HEAD"), git(repo, "rev-parse", "main"));
        assert.isNull(read(NodePath.join(entry!, "gen", "a.pb.go")));
        assert.strictEqual(read(NodePath.join(entry!, "gen", "c.pb.go")), "message C {}\n");
        assert.strictEqual(runs(), 2);
        // Hooks wait for the thread that takes it.
        assert.strictEqual(hookRuns().length, hooksBefore);

        const settings = yield* ServerSettings.ServerSettingsService;
        yield* settings.updateSettings({ readyWorktrees: 0 });
        yield* ready.maintain;
        assert.deepStrictEqual(yield* readyEntries, []);
        assert.deepStrictEqual([...locks(repo).keys()], [repo]);
        assert.isUndefined(yield* ready.takeFor(project));
      }).pipe(Effect.provide(layerFor(project)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("falls back to git worktree add when the ready worktree is gone", () =>
    Effect.gen(function* () {
      const { repo, project } = yield* fixture;
      yield* Effect.gen(function* () {
        const ready = yield* ReadyWorktrees.ReadyWorktrees;
        yield* ready.maintain;
        const [entry] = yield* readyEntries;
        NodeFS.rmSync(entry!, { recursive: true, force: true });

        const thread = yield* launch(project, "feature");
        assert.isFalse(thread.taken);
        assert.strictEqual(git(thread.path, "rev-parse", "--abbrev-ref", "HEAD"), "feature");
        assert.strictEqual(read(NodePath.join(thread.path, "main.go")), "package main\n");
        assert.isTrue(NodeFS.existsSync(repo));
      }).pipe(Effect.provide(layerFor(project)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("keeps production and dev ready worktrees isolated when sharing baseDir", () =>
    Effect.gen(function* () {
      const { repo, project } = yield* fixture;
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.realPath(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-shared-base-" }),
      );
      const serverLayer = (options: {
        readonly devUrl: URL | undefined;
        readonly readyWorktrees: number;
      }) => {
        const configLayer = Layer.effect(
          ServerConfig.ServerConfig,
          Effect.gen(function* () {
            const base = yield* ServerConfig.ServerConfig;
            const derived = yield* ServerConfig.deriveServerPaths(baseDir, options.devUrl);
            yield* ServerConfig.ensureServerDirectories(derived);
            return ServerConfig.make({ ...base, baseDir, ...derived, devUrl: options.devUrl });
          }),
        ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)));
        return Layer.effect(
          ReadyWorktrees.ReadyWorktrees,
          ReadyWorktrees.make(Effect.succeed([project])),
        ).pipe(
          Layer.provideMerge(WorktreePrewarm.layer),
          Layer.provideMerge(GitVcsDriver.layer),
          Layer.provideMerge(
            ServerSettings.ServerSettingsService.layerTest({
              readyWorktrees: options.readyWorktrees,
            }),
          ),
          Layer.provideMerge(configLayer),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
      };

      const entry = yield* Effect.gen(function* () {
        const ready = yield* ReadyWorktrees.ReadyWorktrees;
        yield* ready.maintain;
        const [created] = yield* readyEntries;
        assert.isDefined(created);
        return created!;
      }).pipe(Effect.provide(serverLayer({ devUrl: undefined, readyWorktrees: 1 })));

      // A dev server sharing baseDir (and caches/) with readyWorktrees: 0 must not touch userdata's pool.
      yield* Effect.gen(function* () {
        const ready = yield* ReadyWorktrees.ReadyWorktrees;
        yield* ready.maintain;
        assert.deepStrictEqual(yield* readyEntries, []);
      }).pipe(
        Effect.provide(
          serverLayer({ devUrl: new URL("http://127.0.0.1:5173"), readyWorktrees: 0 }),
        ),
      );

      assert.isTrue(NodeFS.existsSync(entry));
      assert.strictEqual(locks(repo).get(entry), "t3-ready");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("cleans up broken ready-prefixed folders without .git on maintain", () =>
    Effect.gen(function* () {
      const { project } = yield* fixture;
      yield* Effect.gen(function* () {
        const ready = yield* ReadyWorktrees.ReadyWorktrees;
        yield* ready.maintain;
        const [entry] = yield* readyEntries;
        assert.isDefined(entry);
        const leftover = `${entry!}.removing-leftover`;
        write(NodePath.join(leftover, "nested", "file.txt"), "stale");

        yield* ready.maintain;
        assert.isFalse(NodeFS.existsSync(leftover));
        assert.deepStrictEqual(yield* readyEntries, [entry]);
      }).pipe(Effect.provide(layerFor(project)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
