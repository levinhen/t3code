// @effect-diagnostics-next-line nodeBuiltinImport:off - a synchronous digest of one id.
import * as NodeCrypto from "node:crypto";

import {
  isListedThreadLineage,
  type OrchestrationV2AppThread,
  type TaskGroupId,
  taskGroupFolderName,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as TaskGroupStore from "./TaskGroupStore.ts";

export interface SharedFolder {
  readonly path: string;
  /** `path` and its real path: agents are told the first, sandboxes check the second. */
  readonly roots: ReadonlyArray<string>;
}

export class TaskGroupFolders extends Context.Service<
  TaskGroupFolders,
  {
    /**
     * The folder an open task group's threads share. Subagents and side chats share their root
     * thread's. Null outside an open group, or when the folder cannot be made.
     */
    readonly forThread: (
      thread: Pick<OrchestrationV2AppThread, "taskGroupId" | "lineage">,
    ) => Effect.Effect<SharedFolder | null>;
    /** Makes the group's folder, so the user can open it before any agent writes there. */
    readonly ensure: (taskGroupId: TaskGroupId) => Effect.Effect<void>;
    /** Deletes the group's folder, as archiving or deleting the group does. */
    readonly remove: (taskGroupId: TaskGroupId) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/TaskGroupFolders") {}

/** Where open task groups' shared folders live, as the server config tells clients. */
export const taskGroupFoldersRoot = (stateDir: string, path: Path.Path) =>
  path.join(stateDir, "task-groups");

// Ids are any string; one that is not a plain name could climb out of the root.
const folderName = (taskGroupId: TaskGroupId) =>
  taskGroupFolderName(taskGroupId) ??
  `id-${NodeCrypto.createHash("sha256").update(taskGroupId).digest("hex").slice(0, 32)}`;

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const taskGroups = yield* TaskGroupStore.TaskGroupStore;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const root = taskGroupFoldersRoot(config.stateDir, path);
  const folderOf = (taskGroupId: TaskGroupId) => path.join(root, folderName(taskGroupId));

  const groupOf = Effect.fnUntraced(function* (
    thread: Pick<OrchestrationV2AppThread, "taskGroupId" | "lineage">,
  ) {
    if (thread.taskGroupId != null) return thread.taskGroupId;
    if (isListedThreadLineage(thread.lineage)) return null;
    const rootThread = yield* projections.getThreadShell(thread.lineage.rootThreadId);
    return rootThread?.taskGroupId ?? null;
  });

  const forThread = Effect.fn("TaskGroupFolders.forThread")(
    function* (thread: Pick<OrchestrationV2AppThread, "taskGroupId" | "lineage">) {
      const taskGroupId = yield* groupOf(thread);
      if (taskGroupId === null) return null;
      const group = yield* taskGroups.getShell(taskGroupId);
      if (Option.isNone(group) || group.value.archivedAt !== null) return null;
      const folder = folderOf(taskGroupId);
      yield* fs.makeDirectory(folder, { recursive: true });
      const real = yield* fs.realPath(folder);
      return { path: folder, roots: [...new Set([folder, real])] } satisfies SharedFolder;
    },
    Effect.catch((cause) =>
      Effect.logWarning("Could not prepare the task group's shared folder.", cause).pipe(
        Effect.as(null),
      ),
    ),
  );

  const ensure = Effect.fn("TaskGroupFolders.ensure")(
    function* (taskGroupId: TaskGroupId) {
      yield* fs.makeDirectory(folderOf(taskGroupId), { recursive: true });
    },
    Effect.catch((cause) =>
      Effect.logWarning("Could not make the task group's shared folder.", cause),
    ),
  );

  const remove = Effect.fn("TaskGroupFolders.remove")(
    function* (taskGroupId: TaskGroupId) {
      yield* fs.remove(folderOf(taskGroupId), { recursive: true, force: true });
    },
    Effect.catch((cause) =>
      Effect.logWarning("Could not delete the task group's shared folder.", cause),
    ),
  );

  // A folder outlives its group when deleting it failed, or an agent wrote to it after. Groups
  // made before shared folders existed get theirs here.
  const sync = Effect.gen(function* () {
    const open = (yield* taskGroups.listShells()).filter((group) => group.archivedAt === null);
    yield* Effect.forEach(open, (group) => ensure(group.id), { discard: true });
    const names = new Set(open.map((group) => folderName(group.id)));
    for (const name of yield* fs.readDirectory(root)) {
      if (!names.has(name))
        yield* fs.remove(path.join(root, name), { recursive: true, force: true });
    }
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Could not sync task groups' shared folders.", cause),
    ),
  );
  yield* sync;

  return TaskGroupFolders.of({ forThread, ensure, remove });
});

export const layer = Layer.effect(TaskGroupFolders, make);
