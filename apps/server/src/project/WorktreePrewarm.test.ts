// @effect-diagnostics nodeBuiltinImport:off - Fixtures drive git directly and read files back.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProjectScript } from "@t3tools/contracts/project";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as WorktreePrewarm from "./WorktreePrewarm.ts";
import * as WorktreeSetupTracker from "./WorktreeSetupTracker.ts";

const layer = WorktreePrewarm.layer.pipe(
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(ServerSettings.ServerSettingsService.layerTest()),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-worktree-prewarm-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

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

// Writes one stub per proto, like protoc, and counts its runs in a file outside the repository.
const generator = (counter: string) =>
  `echo run >> '${counter}'; for f in protos/*.proto; do n=$(basename "$f" .proto); mkdir -p gen; { cat "$f"; echo "// $T3CODE_PREWARM"; } > "gen/$n.pb.go"; done; echo "generated"`;

const setup = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "worktree-prewarm-" });
  const repo = NodePath.join(root, "repo");
  const counter = NodePath.join(root, "runs");
  NodeFS.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  write(NodePath.join(repo, ".gitignore"), "*.pb.go\nlocal.env\n");
  write(NodePath.join(repo, "protos", "a.proto"), "message A {}\n");
  write(NodePath.join(repo, "protos", "b.proto"), "message B {}\n");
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
  const project = { id: ProjectId.make("project"), workspaceRoot: repo, scripts: [script] };
  let worktrees = 0;
  const worktree = (ref = "main") => {
    const target = NodePath.join(root, `worktree-${++worktrees}`);
    git(repo, "worktree", "add", "-q", "--detach", target, ref);
    return target;
  };
  const runs = () => (read(counter) ?? "").split("\n").filter(Boolean).length;
  return { repo, project, worktree, runs };
});

const prepare = (
  project: WorktreePrewarm.PrewarmProject,
  worktreePath: string,
  options: { readonly allowCommand?: boolean; readonly fresh?: boolean } = {},
) =>
  Effect.gen(function* () {
    const prewarm = yield* WorktreePrewarm.WorktreePrewarm;
    const found = yield* prewarm.forWorktree({
      project,
      worktreePath,
      fresh: options.fresh ?? true,
      allowCommand: options.allowCommand ?? true,
    });
    assert.isNotNull(found);
    return yield* found!.run;
  });

describe("WorktreePrewarm", () => {
  it.effect("runs once per set of inputs and fills each worktree from the template", () =>
    Effect.gen(function* () {
      const { repo, project, worktree, runs } = yield* setup;
      const first = worktree();
      const result = yield* prepare(project, first);
      assert.strictEqual(result.status, "applied");
      assert.strictEqual(read(NodePath.join(first, "gen", "a.pb.go")), "message A {}\n// 1\n");
      assert.strictEqual(runs(), 1);

      // A code-only commit keeps the inputs, so the next worktree reuses the snapshot.
      write(NodePath.join(repo, "main.go"), "package main\n\nfunc main() {}\n");
      git(repo, "commit", "-qam", "code");
      const second = worktree();
      assert.strictEqual((yield* prepare(project, second)).status, "applied");
      assert.strictEqual(runs(), 1);
      assert.strictEqual(read(NodePath.join(second, "gen", "b.pb.go")), "message B {}\n// 1\n");

      // Worktrees get their own copies.
      write(NodePath.join(first, "gen", "a.pb.go"), "edited");
      assert.strictEqual(read(NodePath.join(second, "gen", "a.pb.go")), "message A {}\n// 1\n");

      // A protocol change runs the script again, and a deleted proto leaves no stub behind.
      git(repo, "rm", "-q", "protos/b.proto");
      write(NodePath.join(repo, "protos", "c.proto"), "message C {}\n");
      git(repo, "add", ".");
      git(repo, "commit", "-qm", "protocol");
      const third = worktree();
      assert.strictEqual((yield* prepare(project, third)).status, "applied");
      assert.strictEqual(runs(), 2);
      assert.isNull(read(NodePath.join(third, "gen", "b.pb.go")));
      assert.strictEqual(read(NodePath.join(third, "gen", "c.pb.go")), "message C {}\n// 1\n");
      // The older worktree keeps what it had.
      assert.strictEqual(read(NodePath.join(second, "gen", "b.pb.go")), "message B {}\n// 1\n");
    }).pipe(Effect.provide(layer), Effect.scoped),
  );

  it.effect("copies only missing ignored outputs, never tracked or other ignored files", () =>
    Effect.gen(function* () {
      const { project, worktree } = yield* setup;
      const first = worktree();
      write(NodePath.join(first, "local.env"), "SECRET=1");
      write(NodePath.join(first, "protos", "a.proto"), "message A { int32 x = 1; }\n");
      // A changed input in an older checkout skips the copy instead of handing out stale stubs.
      assert.strictEqual((yield* prepare(project, first, { fresh: false })).status, "skipped");
      git(first, "checkout", "--", "protos/a.proto");
      write(NodePath.join(first, "gen", "a.pb.go"), "mine");
      assert.strictEqual((yield* prepare(project, first, { fresh: false })).status, "applied");
      assert.strictEqual(read(NodePath.join(first, "gen", "a.pb.go")), "mine");
      assert.strictEqual(read(NodePath.join(first, "gen", "b.pb.go")), "message B {}\n// 1\n");

      const second = worktree();
      assert.strictEqual((yield* prepare(project, second)).status, "applied");
      assert.isNull(read(NodePath.join(second, "local.env")));
      assert.strictEqual(read(NodePath.join(second, "gen", "a.pb.go")), "message A {}\n// 1\n");
    }).pipe(Effect.provide(layer), Effect.scoped),
  );

  it.effect("runs no command where the project's commands are not permitted", () =>
    Effect.gen(function* () {
      const { project, worktree, runs } = yield* setup;
      const first = worktree();
      const skipped = yield* prepare(project, first, { allowCommand: false });
      assert.strictEqual(skipped.status, "skipped");
      assert.strictEqual(runs(), 0);
      // A snapshot someone else made is only files, so it is still copied.
      assert.strictEqual((yield* prepare(project, worktree())).status, "applied");
      assert.strictEqual(
        (yield* prepare(project, first, { allowCommand: false })).status,
        "applied",
      );
      assert.strictEqual(runs(), 1);
    }).pipe(Effect.provide(layer), Effect.scoped),
  );

  it.effect("discards a snapshot whose files changed, and refresh replaces stale outputs", () =>
    Effect.gen(function* () {
      const { repo, project, worktree, runs } = yield* setup;
      const prewarm = yield* WorktreePrewarm.WorktreePrewarm;
      assert.strictEqual(
        (yield* prewarm.prewarm({ project, cwd: repo, ref: "main" })).status,
        "applied",
      );
      const { providerStatusCacheDir } = yield* ServerConfig.ServerConfig;
      const stored = NodeFS.readdirSync(providerStatusCacheDir, { recursive: true })
        .map(String)
        .filter((file) => file.endsWith(NodePath.join("files", "gen", "a.pb.go")));
      // The test config may share its cache folder across tests; only this repository's counts.
      assert.isAtLeast(stored.length, 1);
      for (const file of stored) {
        write(NodePath.join(providerStatusCacheDir, file), "tampered and longer");
      }

      const first = worktree();
      assert.strictEqual((yield* prepare(project, first)).status, "applied");
      assert.strictEqual(read(NodePath.join(first, "gen", "a.pb.go")), "message A {}\n// 1\n");
      assert.strictEqual(runs(), 2);

      write(NodePath.join(first, "gen", "old.pb.go"), "stale");
      const check = yield* prewarm.check({ project, worktreePath: first });
      assert.deepStrictEqual(check?.extra, ["gen/old.pb.go"]);
      assert.deepStrictEqual(check?.missing, []);
      assert.strictEqual(
        (yield* prewarm.refresh({ project, worktreePath: first })).status,
        "applied",
      );
      assert.isNull(read(NodePath.join(first, "gen", "old.pb.go")));
      assert.deepStrictEqual((yield* prewarm.check({ project, worktreePath: first }))?.extra, []);
    }).pipe(Effect.provide(layer), Effect.scoped),
  );

  it.effect("fills a launch's worktree in the setup-script stage", () =>
    Effect.gen(function* () {
      const { project, worktree } = yield* setup;
      // Taken where ThreadLaunchService is built; a launch runs in its requester's context.
      const service = yield* WorktreePrewarm.WorktreePrewarm;
      const tracker = yield* WorktreeSetupTracker.make;
      const threadId = ThreadId.make("thread-prewarm");
      yield* tracker.begin({
        threadId,
        branch: null,
        baseRef: null,
        stages: ["setup-script", "agent"],
        fiber: null,
      });
      yield* tracker.stageStatus(threadId, "setup-script", "running");
      const target = worktree();
      const launched = yield* WorktreePrewarm.startForLaunch({
        service: Option.some(service),
        tracker,
        threadId,
        project,
        worktreePath: target,
        fresh: true,
        projectCommands: "permitted",
      });
      assert.isTrue(launched.present);
      yield* launched.whenNoScript;
      yield* launched.join;
      assert.strictEqual(read(NodePath.join(target, "gen", "a.pb.go")), "message A {}\n// 1\n");
      const stage = (yield* tracker.get(threadId))?.stages.find(
        (entry) => entry.id === "setup-script",
      );
      assert.strictEqual(stage?.status, "done");
      assert.include(stage?.detail ?? "", "copied 2 generated files");
    }).pipe(Effect.provide(layer), Effect.scoped),
  );
});
