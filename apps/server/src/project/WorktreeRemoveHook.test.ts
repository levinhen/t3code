// @effect-diagnostics nodeBuiltinImport:off - Fixtures read back what the actions wrote.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { ProjectScript } from "@t3tools/contracts/project";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import {
  layerTaskFoldersWithGit,
  type TaskFoldersTestState,
} from "../workspace/TaskFolders.testkit.ts";
import * as WorktreeRemoveHook from "./WorktreeRemoveHook.ts";

const projectRoot = "/projects/app";
const action = (id: string, command: string, runOnWorktreeRemove = true): ProjectScript => ({
  id,
  name: id,
  command,
  icon: "configure",
  runOnWorktreeCreate: false,
  runOnWorktreeRemove,
});

const layerWith = (scripts: ReadonlyArray<ProjectScript>) =>
  WorktreeRemoveHook.layer.pipe(
    Layer.provide(
      Layer.mock(ProjectStore.ProjectStoreV2)({
        listShells: (options) =>
          Effect.succeed(
            options?.workspaceRoots?.includes(projectRoot)
              ? [
                  {
                    id: ProjectId.make("project"),
                    workspaceRoot: projectRoot,
                    scripts,
                  } as OrchestrationProjectShell,
                ]
              : [],
          ),
      }),
    ),
    Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
    Layer.provideMerge(NodeServices.layer),
  );

const worktree = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "worktree-remove-hook-" }),
  );
});

const read = (file: string) => (NodeFS.existsSync(file) ? NodeFS.readFileSync(file, "utf8") : null);

it.effect("runs delete actions inside the worktree with its paths, past a failing one", () =>
  Effect.gen(function* () {
    const target = yield* worktree;
    const hook = yield* WorktreeRemoveHook.WorktreeRemoveHook;
    yield* hook.beforeRemove({ projectRoot, worktreePath: target, projectCommands: "permitted" });

    assert.strictEqual(read(NodePath.join(target, "first-attempt")), "");
    assert.strictEqual(read(NodePath.join(target, "seen")), `${target}|${target}|${projectRoot}\n`);
    assert.strictEqual(read(NodePath.join(target, "dev-server")), null);
  }).pipe(
    Effect.provide(
      layerWith([
        action("fails", "touch first-attempt && exit 3"),
        action("records", 'echo "$PWD|$T3CODE_WORKTREE_PATH|$T3CODE_PROJECT_ROOT" > seen'),
        action("dev-server", "touch dev-server", false),
      ]),
    ),
    Effect.scoped,
  ),
);

it.effect("leaves the actions out when project commands are not permitted", () =>
  Effect.gen(function* () {
    const target = yield* worktree;
    const hook = yield* WorktreeRemoveHook.WorktreeRemoveHook;
    yield* hook.beforeRemove({
      projectRoot,
      worktreePath: target,
      projectCommands: Effect.succeed("request-not-permitted"),
    });
    yield* hook.beforeRemove({
      projectRoot: "/projects/other",
      worktreePath: target,
      projectCommands: "permitted",
    });

    assert.strictEqual(read(NodePath.join(target, "ran")), null);
  }).pipe(Effect.provide(layerWith([action("clean", "touch ran")])), Effect.scoped),
);

it.live("task folders call the hook for each worktree while it still exists", () => {
  const state: TaskFoldersTestState = { workspaceRoot: "/unset", trackedFolders: [], thread: null };
  const calls: Array<{ projectRoot: string; worktreePath: string; existed: boolean }> = [];
  const hook = Layer.succeed(
    WorktreeRemoveHook.WorktreeRemoveHook,
    WorktreeRemoveHook.WorktreeRemoveHook.of({
      beforeRemove: (input) =>
        Effect.sync(() => {
          calls.push({
            projectRoot: input.projectRoot,
            worktreePath: input.worktreePath,
            existed: NodeFS.existsSync(input.worktreePath),
          });
        }),
    }),
  );
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const tmp = yield* worktree;
    const run = (cwd: string, ...args: ReadonlyArray<string>) =>
      git.execute({ operation: "worktree-remove-hook-test", cwd, args });
    const repository = Effect.fnUntraced(function* (relative: string) {
      const folder = path.join(tmp, relative);
      yield* fileSystem.makeDirectory(folder, { recursive: true });
      yield* run(folder, "init", "-b", "main");
      yield* run(folder, "config", "user.email", "hook@example.test");
      yield* run(folder, "config", "user.name", "Hook");
      yield* fileSystem.writeFileString(path.join(folder, "README.md"), `${relative}\n`);
      yield* run(folder, "add", ".");
      yield* run(folder, "commit", "-m", "initial");
      return folder;
    });
    const shop = yield* repository("shop");
    const api = yield* repository("shop/api");
    state.workspaceRoot = shop;
    state.trackedFolders = [{ path: api, name: "api" }];
    const taskFolders = yield* TaskFolders.TaskFolders;

    const plain = path.join(tmp, "plain");
    yield* run(shop, "worktree", "add", "-q", "-b", "plain", plain);
    yield* taskFolders.removeWorktree({
      cwd: shop,
      path: plain,
      force: true,
      projectCommands: "permitted",
    });
    assert.deepStrictEqual(calls, [{ projectRoot: shop, worktreePath: plain, existed: true }]);
    assert.isFalse(yield* fileSystem.exists(plain));

    calls.length = 0;
    const created = yield* taskFolders.createForProjectFolder(
      { cwd: shop, refName: "main", newRefName: "feature", path: null },
      { projectCommands: "permitted" },
    );
    const taskFolder = (yield* taskFolders.find(created!.worktree.path))!;
    yield* taskFolders.removeWorktree({
      cwd: shop,
      path: taskFolder.projectPath,
      force: true,
      projectCommands: "permitted",
    });
    assert.sameDeepMembers(calls, [
      { projectRoot: api, worktreePath: taskFolder.repositories[0]!.worktreePath, existed: true },
      { projectRoot: shop, worktreePath: taskFolder.projectPath, existed: true },
    ]);
    assert.isFalse(yield* fileSystem.exists(taskFolder.projectPath));
  }).pipe(
    Effect.provide(
      layerTaskFoldersWithGit(state).pipe(
        Layer.provide(hook),
        Layer.provideMerge(
          GitVcsDriver.layer.pipe(
            Layer.provideMerge(
              ServerConfig.layerTest(process.cwd(), { prefix: "t3-worktree-remove-hook-" }),
            ),
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
    ),
    Effect.scoped,
  );
});
