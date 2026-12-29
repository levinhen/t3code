import { CommandId, EventId, TaskGroupId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationTaskGroupShell, type TaskGroupCreateInput, type TaskGroupDeleteResult, TaskGroupError, type TaskGroupUndeleteInput, type TaskGroupUpdateInput } from "@t3tools/contracts/orchestrationTaskGroup";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as EventSink from "./EventSink.ts";
import * as TaskGroupFolders from "./TaskGroupFolders.ts";
import * as TaskGroupStore from "./TaskGroupStore.ts";
import * as TaskGroupTitleService from "./TaskGroupTitleService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

export class TaskGroupService extends Context.Service<
  TaskGroupService,
  {
    readonly create: (
      input: TaskGroupCreateInput,
    ) => Effect.Effect<{ readonly taskGroup: OrchestrationTaskGroupShell }, TaskGroupError>;
    readonly update: (
      input: TaskGroupUpdateInput,
    ) => Effect.Effect<{ readonly taskGroup: OrchestrationTaskGroupShell }, TaskGroupError>;
    readonly remove: (input: {
      readonly taskGroupId: TaskGroupId;
    }) => Effect.Effect<TaskGroupDeleteResult, TaskGroupError>;
    /** Brings a deleted group back as it was; its shared folder survives a prompt undo. */
    readonly undelete: (
      input: TaskGroupUndeleteInput,
    ) => Effect.Effect<{ readonly taskGroup: OrchestrationTaskGroupShell }, TaskGroupError>;
    readonly regenerateTitle: (input: {
      readonly taskGroupId: TaskGroupId;
    }) => Effect.Effect<{ readonly ok: true }, TaskGroupError>;
    /** Sends the unchanged shell again, so clients see what is stored beside it, such as its room. */
    readonly republish: (input: {
      readonly taskGroupId: TaskGroupId;
    }) => Effect.Effect<void, TaskGroupError>;
  }
>()("t3/orchestration-v2/TaskGroupService") {}

function eventFields(
  taskGroupId: TaskGroupId,
  occurredAt: string,
  eventId: string,
  commandId: CommandId | null,
) {
  return {
    aggregateKind: "task_group",
    aggregateId: taskGroupId,
    eventId: EventId.make(eventId),
    occurredAt,
    commandId,
    causationEventId: null,
    correlationId: commandId,
    metadata: {},
  } as const;
}

const isTaskGroupError = Schema.is(TaskGroupError);

/** How long a deleted group's shared folder waits for an undo before it is deleted. */
export const DELETED_FOLDER_GRACE = "1 minute";

const make = Effect.gen(function* () {
  const taskGroups = yield* TaskGroupStore.TaskGroupStore;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const titles = yield* TaskGroupTitleService.TaskGroupTitleService;
  const folders = yield* TaskGroupFolders.TaskGroupFolders;
  const events = yield* EventSink.EventSinkV2;
  const scope = yield* Effect.scope;
  const folderRemovals = yield* FiberMap.make<TaskGroupId>();

  const mapError = (taskGroupId: TaskGroupId) =>
    Effect.mapError(
      (error: TaskGroupError | TaskGroupStore.TaskGroupStoreError | EventSink.EventSinkV2Error) => {
        const cause = error._tag === "EventSinkWriteError" ? error.cause : error;
        return isTaskGroupError(cause)
          ? cause
          : new TaskGroupError({ taskGroupId, reason: "unavailable", cause: error });
      },
    );

  const requireGroup = Effect.fn("TaskGroupService.requireGroup")(function* (
    taskGroupId: TaskGroupId,
  ) {
    const group = yield* taskGroups.getShell(taskGroupId);
    return yield* Option.match(group, {
      onSome: Effect.succeed,
      onNone: () => new TaskGroupError({ taskGroupId, reason: "not-found" }),
    });
  });

  const create = Effect.fn("TaskGroupService.create")(function* (input: TaskGroupCreateInput) {
    const taskGroupId = input.taskGroupId ?? TaskGroupId.make(yield* randomUuidV4);
    const members = [...new Set(input.threadIds)];
    const { taskGroup, created } = yield* events
      .commitTaskGroupChange(
        Effect.gen(function* () {
          const current = yield* taskGroups.getShell(taskGroupId);
          if (Option.isSome(current))
            return { result: { taskGroup: current.value, created: false } };
          const reserved = yield* taskGroups.getShell(taskGroupId, { includeDeleted: true });
          if (Option.isSome(reserved)) {
            return yield* new TaskGroupError({ taskGroupId, reason: "already-exists" });
          }
          const now = DateTime.formatIso(yield* DateTime.now);
          const taskGroup: OrchestrationTaskGroupShell = {
            id: taskGroupId,
            title: input.title ?? TaskGroupTitleService.TASK_GROUP_PLACEHOLDER_TITLE,
            hasCustomTitle: input.title !== undefined,
            color: input.color ?? "slate",
            pinnedAt: null,
            pinOrderKey: null,
            archivedAt: null,
            createdAt: now,
            updatedAt: now,
          };
          const commandId = CommandId.make(
            `${TaskGroupTitleService.TASK_GROUP_CREATION_COMMAND_PREFIX}${yield* randomUuidV4}`,
          );
          return {
            result: { taskGroup, created: true },
            event: {
              ...eventFields(taskGroupId, now, yield* randomUuidV4, commandId),
              type: "task_group.created",
              payload: taskGroup,
            } as const,
            memberships: members.map((threadId) => ({ threadId, taskGroupId })),
          };
        }),
      )
      .pipe(mapError(taskGroupId));

    if (created) yield* folders.ensure(taskGroupId);
    if (
      created &&
      !taskGroup.hasCustomTitle &&
      members.length > 0 &&
      input.autoSummarizeTitle !== false
    ) {
      yield* titles.request(taskGroupId);
    }
    return { taskGroup };
  });

  const update = Effect.fn("TaskGroupService.update")(function* (input: TaskGroupUpdateInput) {
    const { taskGroupId } = input;
    const { taskGroup, members, reopenedFrom, archived } = yield* events
      .commitTaskGroupChange(
        Effect.gen(function* () {
          const current = yield* requireGroup(taskGroupId);
          const reopenedFrom = input.archived === false ? current.archivedAt : null;
          const now = DateTime.formatIso(yield* DateTime.now);
          const taskGroup: OrchestrationTaskGroupShell = {
            ...current,
            title: input.title ?? current.title,
            hasCustomTitle:
              input.hasCustomTitle ?? (input.title !== undefined || current.hasCustomTitle),
            color: input.color ?? current.color,
            pinnedAt:
              input.pinned === undefined
                ? current.pinnedAt
                : input.pinned
                  ? (current.pinnedAt ?? now)
                  : null,
            pinOrderKey:
              input.pinned === false
                ? null
                : input.pinOrderKey === undefined
                  ? current.pinOrderKey
                  : input.pinOrderKey,
            archivedAt:
              input.archived === undefined
                ? current.archivedAt
                : input.archived
                  ? (current.archivedAt ?? now)
                  : null,
            updatedAt: now,
          };
          const members =
            (input.archived === true && input.settleMemberThreads === true) || reopenedFrom !== null
              ? yield* taskGroups.listMemberIds(taskGroupId)
              : [];
          // Room state is read from its own table, so the event leaves it out.
          const { room: _room, ...payload } = taskGroup;
          return {
            result: {
              taskGroup,
              members,
              reopenedFrom,
              archived: current.archivedAt === null && taskGroup.archivedAt !== null,
            },
            event: {
              ...eventFields(taskGroupId, now, yield* randomUuidV4, null),
              type: "task_group.updated",
              payload,
            } as const,
          };
        }),
      )
      .pipe(mapError(taskGroupId));

    if (archived) yield* folders.remove(taskGroupId);
    if (reopenedFrom !== null) yield* folders.ensure(taskGroupId);
    const archivedAt = taskGroup.archivedAt;
    if (archivedAt !== null && members.length > 0) {
      yield* Effect.forEach(
        members,
        (threadId) =>
          Effect.gen(function* () {
            const shell = yield* threads.getThreadShell(threadId);
            if (
              shell === null ||
              shell.archivedAt !== null ||
              shell.settledOverride === "settled" ||
              shell.taskGroupId !== taskGroupId
            )
              return;
            const expectedArchivedTaskGroup = { taskGroupId, archivedAt };
            if (shell.activeRunId !== null) {
              yield* threads
                .closeAfterRun({
                  action: "settle",
                  projectId: shell.projectId,
                  threadId,
                  runId: shell.activeRunId,
                  expectedArchivedTaskGroup,
                })
                .pipe(Effect.ignore({ log: true }), Effect.forkIn(scope));
              return;
            }
            yield* threads.dispatch({
              type: "thread.settle",
              commandId: CommandId.make(`server:task-group-settle:${yield* randomUuidV4}`),
              threadId,
              expectedArchivedTaskGroup,
            });
          }).pipe(Effect.ignore({ log: true })),
        { concurrency: 4, discard: true },
      );
    }
    // Restoring undoes the completion: members it settled come back; ones settled before stay.
    if (reopenedFrom !== null && members.length > 0) {
      yield* Effect.forEach(
        members,
        (threadId) =>
          Effect.gen(function* () {
            const shell = yield* threads.getThreadShell(threadId);
            if (
              shell === null ||
              shell.archivedAt !== null ||
              shell.taskGroupId !== taskGroupId ||
              shell.settledOverride !== "settled" ||
              shell.settledAt === null ||
              DateTime.formatIso(shell.settledAt) < reopenedFrom
            )
              return;
            yield* threads.dispatch({
              type: "thread.unsettle",
              commandId: CommandId.make(`server:task-group-unsettle:${yield* randomUuidV4}`),
              threadId,
              reason: "user",
            });
          }).pipe(Effect.ignore({ log: true })),
        { concurrency: 4, discard: true },
      );
    }
    return { taskGroup };
  });

  const remove = Effect.fn("TaskGroupService.remove")(function* ({
    taskGroupId,
  }: {
    readonly taskGroupId: TaskGroupId;
  }) {
    const removed = yield* events
      .commitTaskGroupChange(
        Effect.gen(function* () {
          const current = yield* taskGroups.getShell(taskGroupId);
          if (Option.isNone(current)) return { result: null };
          const members = yield* taskGroups.listMemberIds(taskGroupId);
          const now = DateTime.formatIso(yield* DateTime.now);
          return {
            result: { threadIds: members },
            event: {
              ...eventFields(taskGroupId, now, yield* randomUuidV4, null),
              type: "task_group.deleted",
              payload: { taskGroupId, deletedAt: now },
            } as const,
            memberships: members.map((threadId) => ({ threadId, taskGroupId: null })),
          };
        }),
      )
      .pipe(mapError(taskGroupId));
    if (removed === null) return { ok: true } as const;
    yield* Effect.sleep(DELETED_FOLDER_GRACE).pipe(
      Effect.andThen(folders.remove(taskGroupId)),
      FiberMap.run(folderRemovals, taskGroupId),
    );
    return { ok: true, threadIds: removed.threadIds } as const;
  });

  const undelete = Effect.fn("TaskGroupService.undelete")(function* (
    input: TaskGroupUndeleteInput,
  ) {
    const { taskGroupId } = input;
    const { taskGroup, revived } = yield* events
      .commitTaskGroupChange(
        Effect.gen(function* () {
          const current = yield* taskGroups.getShell(taskGroupId);
          if (Option.isSome(current))
            return { result: { taskGroup: current.value, revived: false } };
          const deleted = yield* taskGroups.getShell(taskGroupId, { includeDeleted: true });
          if (Option.isNone(deleted)) {
            return yield* new TaskGroupError({ taskGroupId, reason: "not-found" });
          }
          // Threads deleted or moved to another group since stay where they are.
          const members: Array<ThreadId> = [];
          for (const threadId of new Set(input.threadIds)) {
            const shell = yield* threads
              .getThreadShell(threadId)
              .pipe(
                Effect.mapError(
                  (cause) => new TaskGroupError({ taskGroupId, reason: "unavailable", cause }),
                ),
              );
            if (shell !== null && shell.deletedAt === null && shell.taskGroupId == null) {
              members.push(threadId);
            }
          }
          const now = DateTime.formatIso(yield* DateTime.now);
          const { room: _room, ...stored } = deleted.value;
          const taskGroup: OrchestrationTaskGroupShell = { ...stored, updatedAt: now };
          // The creation prefix keeps the members' return from renaming the group.
          const commandId = CommandId.make(
            `${TaskGroupTitleService.TASK_GROUP_CREATION_COMMAND_PREFIX}${yield* randomUuidV4}`,
          );
          return {
            result: { taskGroup, revived: true },
            event: {
              ...eventFields(taskGroupId, now, yield* randomUuidV4, commandId),
              type: "task_group.created",
              payload: taskGroup,
            } as const,
            memberships: members.map((threadId) => ({ threadId, taskGroupId })),
          };
        }),
      )
      .pipe(mapError(taskGroupId));
    if (revived) {
      yield* FiberMap.remove(folderRemovals, taskGroupId);
      if (taskGroup.archivedAt === null) yield* folders.ensure(taskGroupId);
    }
    return { taskGroup };
  });

  const regenerateTitle = Effect.fn("TaskGroupService.regenerateTitle")(function* ({
    taskGroupId,
  }: {
    readonly taskGroupId: TaskGroupId;
  }) {
    yield* requireGroup(taskGroupId).pipe(mapError(taskGroupId));
    yield* titles.regenerate(taskGroupId);
    return { ok: true } as const;
  });

  const republish = Effect.fn("TaskGroupService.republish")(function* (input: {
    readonly taskGroupId: TaskGroupId;
  }) {
    const { taskGroupId } = input;
    yield* events
      .commitTaskGroupChange(
        Effect.gen(function* () {
          const { room: _room, ...payload } = yield* requireGroup(taskGroupId);
          const now = DateTime.formatIso(yield* DateTime.now);
          return {
            result: undefined,
            event: {
              ...eventFields(taskGroupId, now, yield* randomUuidV4, null),
              type: "task_group.updated",
              payload,
            } as const,
          };
        }),
      )
      .pipe(mapError(taskGroupId));
  });

  return TaskGroupService.of({ create, update, remove, undelete, regenerateTitle, republish });
});

export const layer = Layer.effect(TaskGroupService, make);
