import { CommandId, type MessageId, type ProjectId, type RunId, type TaskGroupId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ChatAttachment, ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { isListedThreadLineage, type OrchestrationV2AppThread, type OrchestrationV2Run, type OrchestrationV2ThreadShell, parseCompactCommand } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { createDeterministicAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as AttachmentClaims from "../orchestration-v2/AttachmentClaims.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as TaskGroupService from "../orchestration-v2/TaskGroupService.ts";
import * as TaskGroupStore from "../orchestration-v2/TaskGroupStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { familyRootId, isFamilyChild } from "./threadFamilyRoom.ts";
import * as DocumentText from "../provider/DocumentText.ts";

export class RoomThreadsError extends Schema.TaggedError<RoomThreadsError>()("RoomThreadsError", {
  operation: Schema.String,
  threadId: Schema.optional(Schema.String),
  /** The thread cannot take this message any more, so retrying will not help. */
  permanent: Schema.Boolean,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Room thread operation '${this.operation}' failed.`;
  }
}

/** What a thread's room membership depends on. */
export type RoomThreadRecord = Pick<
  OrchestrationV2AppThread,
  | "archivedAt"
  | "creationSource"
  | "delegatedFrom"
  | "deletedAt"
  | "id"
  | "lineage"
  | "modelSelection"
  | "projectId"
  | "providerInstanceId"
  | "taskGroupId"
>;

export type RoomThreadSignal =
  /** The thread may have joined, left, or changed in a way its room membership depends on. */
  | { readonly type: "membership"; readonly threadId: ThreadId }
  /** A run, message or request changed; a member may have become idle or started a delivery. */
  | { readonly type: "activity"; readonly threadId: ThreadId }
  | { readonly type: "user-message"; readonly threadId: ThreadId; readonly messageId: MessageId };

export interface RoomGroup {
  readonly title: string;
  readonly archivedAt: string | null;
}

/** A running run as a room steer sees it; the orchestrator checks it again under the thread lock. */
export interface RoomSteerTarget {
  readonly run: OrchestrationV2Run;
  /** Running a provider turn, not being stopped, in a session that steers without interrupting tools. */
  readonly steerable: boolean;
  /** The session takes attachments with a steer instead of restarting the turn for them. */
  readonly acceptsAttachments: boolean;
}

/** What became of a steer: its user message's state in the run it joined. */
export type RoomSteerState = "missing" | "pending" | "read" | "cancelled";

/**
 * What rooms need from threads and task groups. Rooms only read projections and send through the
 * same commands a client would, so this is the whole surface they touch.
 */
export class RoomThreads extends Context.Service<
  RoomThreads,
  {
    readonly getShell: (
      threadId: ThreadId,
    ) => Effect.Effect<OrchestrationV2ThreadShell | null, RoomThreadsError>;
    /** The thread's own row. Membership checks run on every MCP request, so they skip the shell. */
    readonly getThread: (
      threadId: ThreadId,
    ) => Effect.Effect<RoomThreadRecord | null, RoomThreadsError>;
    /** Threads this thread started as tasks, whatever became of them. */
    readonly listTaskThreadIds: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<ThreadId>, RoomThreadsError>;
    /** The thread's newest runs, and the named ones wherever they are. */
    readonly getRuns: (
      threadId: ThreadId,
      input: { readonly latest: number; readonly runIds?: ReadonlyArray<RunId> },
    ) => Effect.Effect<ReadonlyArray<OrchestrationV2Run>, RoomThreadsError>;
    /** The run a message started, once one took it. */
    readonly getMessageRun: (
      threadId: ThreadId,
      messageId: MessageId,
    ) => Effect.Effect<
      { readonly found: boolean; readonly run: OrchestrationV2Run | null },
      RoomThreadsError
    >;
    /** Whether any of these runs was a compaction. */
    readonly anyCompaction: (
      threadId: ThreadId,
      runIds: ReadonlyArray<RunId>,
    ) => Effect.Effect<boolean, RoomThreadsError>;
    /** Queues a message as a server agent message; it starts at once on an idle thread. */
    readonly send: (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly commandId: CommandId;
      readonly messageId: MessageId;
      readonly text: string;
      readonly attachments: ReadonlyArray<ChatAttachment>;
    }) => Effect.Effect<void, RoomThreadsError>;
    /** Starts an idle thread in the group, which joins the group's room like any thread there. */
    readonly createThread: (input: {
      readonly commandId: CommandId;
      readonly threadId: ThreadId;
      readonly taskGroupId: TaskGroupId;
      readonly projectId: ProjectId;
      readonly title: string;
      readonly modelSelection: ModelSelection;
      readonly runtimeMode: RuntimeMode;
      readonly interactionMode: ProviderInteractionMode;
      readonly branch: OrchestrationV2ThreadShell["branch"];
      readonly worktreePath: OrchestrationV2ThreadShell["worktreePath"];
    }) => Effect.Effect<void, RoomThreadsError>;
    /**
     * Keeps the room's own copy of files the user just uploaded, so they outlive the upload and
     * every member it wakes can be sent them. A retry with the same uploads gives the same ids.
     */
    readonly claimAttachments: (
      roomId: TaskGroupId,
      attachments: ReadonlyArray<ChatAttachment>,
    ) => Effect.Effect<ReadonlyArray<ChatAttachment>, RoomThreadsError>;
    readonly steerTarget: (
      threadId: ThreadId,
      runId: RunId,
    ) => Effect.Effect<RoomSteerTarget | null, RoomThreadsError>;
    /** Joins the run as an active steer, or fails; it never queues or starts a turn. */
    readonly steer: (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly commandId: CommandId;
      readonly messageId: MessageId;
      readonly text: string;
      readonly attachments: ReadonlyArray<ChatAttachment>;
    }) => Effect.Effect<void, RoomThreadsError>;
    readonly steerState: (
      threadId: ThreadId,
      runId: RunId,
      messageId: MessageId,
    ) => Effect.Effect<RoomSteerState, RoomThreadsError>;
    readonly interrupt: (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly commandId: CommandId;
    }) => Effect.Effect<void, RoomThreadsError>;
    readonly hasGuestShare: (threadId: ThreadId) => Effect.Effect<boolean, RoomThreadsError>;
    readonly closeGuestShare: (input: {
      readonly threadId: ThreadId;
      readonly commandId: CommandId;
    }) => Effect.Effect<void, RoomThreadsError>;
    readonly listGroupThreadIds: (
      taskGroupId: TaskGroupId,
    ) => Effect.Effect<ReadonlyArray<ThreadId>, RoomThreadsError>;
    readonly getGroup: (
      taskGroupId: TaskGroupId,
    ) => Effect.Effect<RoomGroup | null, RoomThreadsError>;
    /** Republishes the group's shell, so sidebars see its room status change. */
    readonly touchGroup: (taskGroupId: TaskGroupId) => Effect.Effect<void>;
    readonly signals: Stream.Stream<RoomThreadSignal>;
  }
>()("t3/room/RoomThreads") {}

/**
 * Copies the room's files into one member thread's own attachment ids. Deleting a thread deletes
 * the files its messages hold, so members must never share the room's copy. Ids come from the
 * delivery message, so sending it again reuses the same copies.
 */
export const copyRoomAttachments = Effect.fn("RoomThreads.copyRoomAttachments")(function* (input: {
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}) {
  if (input.attachments.length === 0) return [];
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const copies = yield* Effect.forEach(input.attachments, (attachment, index) =>
    Effect.gen(function* () {
      const id = createDeterministicAttachmentId(
        input.threadId,
        `${input.messageId}:${index}:${attachment.id}`,
      );
      if (id === null) return null;
      const copy: ChatAttachment = { ...attachment, id: ChatAttachmentId.make(id) };
      const from = resolveAttachmentPath({ attachmentsDir, attachment });
      const to = resolveAttachmentPath({ attachmentsDir, attachment: copy });
      if (from === null || to === null) return null;
      if (!(yield* fileSystem.exists(to))) {
        yield* fileSystem.copyFile(from, to);
        // Files keep their extracted text beside them; agents read it instead of the bytes.
        if (yield* fileSystem.exists(`${from}.txt`)) {
          yield* fileSystem.copyFile(`${from}.txt`, `${to}.txt`);
        }
      }
      return copy;
    }).pipe(
      // A file the room lost goes without; the member still gets the message.
      Effect.catchCause((cause) =>
        Effect.logWarning("room.attachment-copy-failed", {
          attachmentId: attachment.id,
          cause,
        }).pipe(Effect.as(null)),
      ),
    ),
  );
  return copies.filter((copy): copy is ChatAttachment => copy !== null);
});

const MEMBERSHIP_EVENTS: ReadonlySet<string> = new Set([
  "thread.created",
  "thread.task-group.updated",
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
]);

const ACTIVITY_EVENTS: ReadonlySet<string> = new Set([
  "run.created",
  "run.updated",
  "message.updated",
  "runtime-request.updated",
  "thread.runtime-mode-updated",
  "thread.interaction-mode-updated",
  "thread.guest-share-updated",
]);

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const taskGroups = yield* TaskGroupStore.TaskGroupStore;
  const taskGroupService = yield* TaskGroupService.TaskGroupService;
  // Claiming copies uploads into the attachments folder with the server's own services.
  const attachmentContext = yield* Effect.context<
    ServerConfig.ServerConfig | FileSystem.FileSystem | DocumentText.DocumentText
  >();
  const failed =
    (operation: string, threadId?: string, permanent = false) =>
    (cause: unknown) =>
      new RoomThreadsError({
        operation,
        ...(threadId === undefined ? {} : { threadId }),
        permanent,
        cause,
      });

  const getRuns: RoomThreads["Service"]["getRuns"] = (threadId, input) =>
    threads
      .getThreadRecords(threadId, ["runs"], {
        latestRunLimit: input.latest,
        ...(input.runIds === undefined ? {} : { runIds: input.runIds }),
      })
      .pipe(
        Effect.map((records) => records.runs),
        Effect.mapError(failed("getRuns", threadId)),
      );

  const getThread: RoomThreads["Service"]["getThread"] = (threadId) =>
    projections.findThread(threadId).pipe(Effect.mapError(failed("getThread", threadId)));
  const listTaskThreadIds: RoomThreads["Service"]["listTaskThreadIds"] = (threadId) =>
    threads
      .listAppOwnedChildThreadIds(threadId)
      .pipe(Effect.mapError(failed("listTaskThreadIds", threadId)));

  return RoomThreads.of({
    getThread,
    listTaskThreadIds,
    getShell: Effect.fn("RoomThreads.getShell")(function* (threadId) {
      return yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("getShell", threadId)));
    }),
    getRuns,
    getMessageRun: Effect.fn("RoomThreads.getMessageRun")(function* (threadId, messageId) {
      const records = yield* threads
        .getThreadRecords(threadId, ["messages"], { messageIds: [messageId] })
        .pipe(Effect.mapError(failed("getMessageRun", threadId)));
      const message = records.messages.find((candidate) => candidate.id === messageId);
      if (message === undefined) return { found: false, run: null };
      if (message.runId === null) return { found: true, run: null };
      const runs = yield* getRuns(threadId, { latest: 1, runIds: [message.runId] });
      return { found: true, run: runs.find((run) => run.id === message.runId) ?? null };
    }),
    anyCompaction: Effect.fn("RoomThreads.anyCompaction")(function* (threadId, runIds) {
      if (runIds.length === 0) return false;
      const records = yield* threads
        .getThreadRecords(threadId, ["messages"], { messageRunIds: runIds, messageRoles: ["user"] })
        .pipe(Effect.mapError(failed("anyCompaction", threadId)));
      return records.messages.some(
        (message) => message.role === "user" && parseCompactCommand(message) !== null,
      );
    }),
    send: Effect.fn("RoomThreads.send")(function* (input) {
      const attachments = yield* copyRoomAttachments(input).pipe(
        Effect.provideContext(attachmentContext),
        Effect.mapError(failed("send", input.threadId)),
      );
      yield* threads
        .sendToThread({
          projectId: input.projectId,
          commandId: input.commandId,
          threadId: input.threadId,
          messageId: input.messageId,
          text: input.text,
          attachments,
          mode: "queue",
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(
          Effect.mapError((cause) =>
            failed(
              "send",
              input.threadId,
              cause._tag === "ThreadManagementThreadArchivedError" ||
                cause._tag === "ThreadManagementThreadNotFoundError",
            )(cause),
          ),
        );
    }),
    createThread: Effect.fn("RoomThreads.createThread")(function* (input) {
      // Creating a thread does not check its provider; a disabled one would refuse every delivery.
      yield* threads
        .assertProviderInstanceEnabled({
          projectId: input.projectId,
          commandId: input.commandId,
          instanceId: input.modelSelection.instanceId,
        })
        .pipe(Effect.mapError(failed("createThread", input.threadId, true)));
      yield* threads
        .dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "server",
          commandId: input.commandId,
          threadId: input.threadId,
          taskGroupId: input.taskGroupId,
          projectId: input.projectId,
          title: input.title,
          modelSelection: input.modelSelection,
          runtimeMode: input.runtimeMode,
          interactionMode: input.interactionMode,
          branch: input.branch,
          worktreePath: input.worktreePath,
        })
        .pipe(Effect.mapError(failed("createThread", input.threadId)));
    }),
    steerTarget: Effect.fn("RoomThreads.steerTarget")(function* (threadId, runId) {
      const runs = yield* getRuns(threadId, { latest: 1, runIds: [runId] });
      const run = runs.find((candidate) => candidate.id === runId);
      if (run === undefined) return null;
      const records = yield* threads
        .getThreadRecords(
          threadId,
          ["providerTurns", "providerThreads", "providerSessions", "turnItems"],
          {
            providerTurnAttemptIds: run.activeAttemptId === null ? [] : [run.activeAttemptId],
            providerThreadIds: run.providerThreadId === null ? [] : [run.providerThreadId],
            turnItemRunIds: [run.id],
            turnItemTypes: ["run_interrupt_request"],
          },
        )
        .pipe(Effect.mapError(failed("steerTarget", threadId)));
      const sessionId = records.providerThreads.find(
        (candidate) => candidate.id === run.providerThreadId,
      )?.providerSessionId;
      const turns = records.providerSessions.find((candidate) => candidate.id === sessionId)
        ?.capabilities.turns;
      const steerable =
        run.status === "running" &&
        records.providerTurns.some(
          (turn) => turn.runAttemptId === run.activeAttemptId && turn.status === "running",
        ) &&
        !records.turnItems.some((item) => item.type === "run_interrupt_request") &&
        turns?.supportsActiveSteering === true &&
        turns.activeSteeringInterruptsTools !== true;
      return {
        run,
        steerable,
        acceptsAttachments: turns?.activeSteeringAcceptsAttachments !== false,
      };
    }),
    steer: Effect.fn("RoomThreads.steer")(function* (input) {
      const attachments = yield* copyRoomAttachments(input).pipe(
        Effect.provideContext(attachmentContext),
        Effect.mapError(failed("steer", input.threadId, true)),
      );
      yield* threads
        .dispatch({
          type: "message.dispatch",
          commandId: input.commandId,
          threadId: input.threadId,
          messageId: input.messageId,
          text: input.text,
          attachments,
          dispatchMode: { type: "steer_active", targetRunId: input.runId },
          steerOnly: true,
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(Effect.mapError(failed("steer", input.threadId, true)));
    }),
    claimAttachments: Effect.fn("RoomThreads.claimAttachments")(function* (roomId, attachments) {
      if (attachments.length === 0) return [];
      const claimed = yield* AttachmentClaims.claimPendingAttachments({
        threadId: `room-${roomId}`,
        attachments,
      }).pipe(
        Effect.provideContext(attachmentContext),
        Effect.mapError(failed("claimAttachments", undefined, true)),
      );
      return claimed.attachments;
    }),
    steerState: Effect.fn("RoomThreads.steerState")(function* (threadId, runId, messageId) {
      const records = yield* threads
        .getThreadRecords(threadId, ["turnItems"], {
          turnItemRunIds: [runId],
          turnItemTypes: ["user_message"],
        })
        .pipe(Effect.mapError(failed("steerState", threadId)));
      const item = records.turnItems.find(
        (candidate) => candidate.type === "user_message" && candidate.messageId === messageId,
      );
      switch (item?.status) {
        case undefined:
          return "missing";
        case "completed":
          return "read";
        case "pending":
        case "running":
          return "pending";
        default:
          return "cancelled";
      }
    }),
    interrupt: Effect.fn("RoomThreads.interrupt")(function* (input) {
      yield* threads
        .interruptThread({
          projectId: input.projectId,
          commandId: input.commandId,
          threadId: input.threadId,
          runId: input.runId,
          reason: "The user stopped the room's work.",
        })
        .pipe(Effect.mapError(failed("interrupt", input.threadId)));
    }),
    hasGuestShare: Effect.fn("RoomThreads.hasGuestShare")(function* (threadId) {
      const records = yield* threads
        .getThreadRecords(threadId, [])
        .pipe(Effect.mapError(failed("hasGuestShare", threadId)));
      return records.thread.guestShare != null;
    }),
    closeGuestShare: Effect.fn("RoomThreads.closeGuestShare")(function* (input) {
      yield* threads
        .dispatch({
          type: "thread.guest-share.close",
          commandId: input.commandId,
          threadId: input.threadId,
        })
        .pipe(Effect.mapError(failed("closeGuestShare", input.threadId)));
    }),
    listGroupThreadIds: Effect.fn("RoomThreads.listGroupThreadIds")(function* (taskGroupId) {
      const rootId = familyRootId(taskGroupId);
      if (rootId !== null) {
        const root = yield* getThread(rootId);
        if (
          root === null ||
          root.deletedAt !== null ||
          root.archivedAt !== null ||
          !isListedThreadLineage(root.lineage)
        )
          return [];
        const result = [rootId];
        const seen = new Set(result);
        for (const parentId of result) {
          for (const childId of yield* listTaskThreadIds(parentId)) {
            if (seen.has(childId)) continue;
            seen.add(childId);
            const child = yield* getThread(childId);
            if (child !== null && isFamilyChild(root, parentId, child)) result.push(childId);
          }
        }
        return result;
      }
      return yield* taskGroups
        .listMemberIds(taskGroupId)
        .pipe(Effect.mapError(failed("listGroupThreadIds")));
    }),
    getGroup: Effect.fn("RoomThreads.getGroup")(function* (taskGroupId) {
      const rootId = familyRootId(taskGroupId);
      if (rootId !== null) {
        const root = yield* threads
          .getThreadShell(rootId)
          .pipe(Effect.mapError(failed("getFamily", rootId)));
        return root === null || root.deletedAt !== null
          ? null
          : {
              title: root.title,
              archivedAt: root.archivedAt === null ? null : DateTime.formatIso(root.archivedAt),
            };
      }
      const group = yield* taskGroups
        .getShell(taskGroupId)
        .pipe(Effect.mapError(failed("getGroup")));
      return Option.isNone(group)
        ? null
        : { title: group.value.title, archivedAt: group.value.archivedAt };
    }),
    touchGroup: Effect.fn("RoomThreads.touchGroup")(function* (taskGroupId) {
      if (familyRootId(taskGroupId) !== null) return;
      yield* taskGroupService.republish({ taskGroupId }).pipe(Effect.ignore({ log: true }));
    }),
    signals: threads.streamDomainEvents.pipe(
      Stream.filter(
        (event) => MEMBERSHIP_EVENTS.has(event.type) || ACTIVITY_EVENTS.has(event.type),
      ),
      Stream.map((event): RoomThreadSignal =>
        event.type === "message.updated" &&
        event.payload.role === "user" &&
        event.payload.createdBy === "user" &&
        (event.payload.creationSource === "web" || event.payload.creationSource === "mobile")
          ? { type: "user-message", threadId: event.threadId, messageId: event.payload.id }
          : {
              type: MEMBERSHIP_EVENTS.has(event.type) ? "membership" : "activity",
              threadId: event.threadId,
            },
      ),
      Stream.catchCause(() => Stream.empty),
    ),
  });
});

export const layer = Layer.effect(RoomThreads, make);
