import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationTaskGroupShell } from "@t3tools/contracts/orchestrationTaskGroup";
import type { OrchestrationV2AppThread, OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as RoomStore from "../room/RoomStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as TaskGroupFolders from "./TaskGroupFolders.ts";
import * as TaskGroupStore from "./TaskGroupStore.ts";

const openId = TaskGroupId.make("open-group");
const archivedId = TaskGroupId.make("archived-group");
const rootThreadId = ThreadId.make("thread:root");

const group = (id: TaskGroupId, archivedAt: string | null): OrchestrationTaskGroupShell => ({
  id,
  title: id,
  hasCustomTitle: true,
  color: "slate",
  pinnedAt: null,
  pinOrderKey: null,
  archivedAt,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
});
const groups = [group(openId, null), group(archivedId, "2026-12-02T00:00:00.000Z")];

const listed = (taskGroupId: TaskGroupId | null) =>
  ({
    taskGroupId,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId },
  }) satisfies Pick<OrchestrationV2AppThread, "taskGroupId" | "lineage">;
const subagent = {
  lineage: { parentThreadId: rootThreadId, relationshipToParent: "subagent", rootThreadId },
} satisfies Pick<OrchestrationV2AppThread, "taskGroupId" | "lineage">;

const layerFolders = TaskGroupFolders.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(TaskGroupStore.TaskGroupStore)({
        getShell: (id) => Effect.succeed(Option.fromNullishOr(groups.find((g) => g.id === id))),
        listShells: () => Effect.succeed(groups),
      }),
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getThreadShell: (threadId) =>
          Effect.succeed(
            threadId === rootThreadId
              ? ({ taskGroupId: openId } as OrchestrationV2ThreadShell)
              : null,
          ),
      }),
    ),
  ),
);

it.layer(
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-task-group-folders-" }).pipe(
    Layer.provideMerge(NodeServices.layer),
  ),
)("TaskGroupFolders", (it) => {
  it.effect("gives an open group's threads and their subagents one folder, and no one else", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const folders = yield* TaskGroupFolders.TaskGroupFolders;

      const shared = yield* folders.forThread(listed(openId));
      assert.isNotNull(shared);
      assert.isTrue(yield* fs.exists(shared!.path));
      assert.include(shared!.roots, shared!.path);
      assert.deepEqual(yield* folders.forThread(subagent), shared);

      assert.isNull(yield* folders.forThread(listed(null)));
      assert.isNull(yield* folders.forThread(listed(archivedId)));
    }).pipe(Effect.provide(layerFolders)),
  );

  it.effect("deletes a group's folder, files and all", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const folders = yield* TaskGroupFolders.TaskGroupFolders;
      const shared = yield* folders.forThread(listed(openId));
      yield* fs.writeFileString(path.join(shared!.path, "plan.md"), "# Plan\n");

      yield* folders.remove(openId);

      assert.isFalse(yield* fs.exists(shared!.path));
    }).pipe(Effect.provide(layerFolders)),
  );

  it.effect("keeps a group whose id is not a plain name inside its root", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const hostile = TaskGroupId.make("../..");
      const folders = yield* TaskGroupFolders.TaskGroupFolders;

      const shared = yield* folders.forThread(listed(hostile));

      assert.isNotNull(shared);
      assert.equal(path.dirname(shared!.path), path.join(stateDir, "task-groups"));
    }).pipe(
      Effect.provide(
        TaskGroupFolders.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(TaskGroupStore.TaskGroupStore)({
                getShell: (id) => Effect.succeedSome(group(id, null)),
                listShells: () => Effect.succeed([]),
              }),
              Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
            ),
          ),
        ),
      ),
    ),
  );

  it.effect("on start, deletes the folders of groups that are archived or gone", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const root = path.join(stateDir, "task-groups");
      for (const name of [openId, archivedId, "deleted-group"]) {
        yield* fs.makeDirectory(path.join(root, name), { recursive: true });
      }

      yield* Effect.provide(Effect.void, layerFolders);

      assert.deepEqual(yield* fs.readDirectory(root), [openId]);
    }),
  );

  it.effect("marks roomMember only for top-level threads in an open room", () =>
    Effect.gen(function* () {
      const folders = yield* TaskGroupFolders.TaskGroupFolders;

      const topMember = yield* folders.forThread(listed(openId));
      assert.strictEqual(topMember?.roomMember, true);

      const child = yield* folders.forThread(subagent);
      assert.isUndefined(child?.roomMember);
    }).pipe(
      Effect.provide(
        TaskGroupFolders.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(TaskGroupStore.TaskGroupStore)({
                getShell: (id) =>
                  Effect.succeed(Option.fromNullishOr(groups.find((g) => g.id === id))),
                listShells: () => Effect.succeed(groups),
              }),
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getThreadShell: (threadId) =>
                  Effect.succeed(
                    threadId === rootThreadId
                      ? ({ taskGroupId: openId } as OrchestrationV2ThreadShell)
                      : null,
                  ),
              }),
              Layer.mock(RoomStore.RoomStore)({
                getState: (roomId) =>
                  Effect.succeed(roomId === openId ? ({ status: "open" } as never) : null),
              }),
            ),
          ),
        ),
      ),
    ),
  );
});
