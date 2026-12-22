import {
  CommandId,
  type MessageId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  ProviderInstanceId,
  ThreadId,
  type TurnItemId,
  type ServerSettings,
  isListedThreadLineage,
} from "@t3tools/contracts";
import {
  remapComposerContextAttachments,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import { leadingComposerAddressees } from "@t3tools/shared/composerModelMentions";
import { withModelEffortDefault } from "@t3tools/shared/modelEffortDefaults";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import {
  makeSubagentChildThread,
  subagentThreadTitle,
} from "@t3tools/provider-core/server/subagentProjection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { OrchestratorV2Error } from "./Orchestrator.ts";
import type {
  ProviderAdapterRegistryV2Error,
  ProviderAdapterRegistryV2Shape,
} from "./ProviderAdapterRegistry.ts";

type MessageCommand = Extract<OrchestrationV2Command, { type: "message.dispatch" }>;

type MemberThread = Pick<
  OrchestrationV2ThreadShell,
  "id" | "title" | "lineage" | "createdBy" | "modelSelection" | "archivedAt" | "deletedAt"
>;

// Thread chips the composer attached, by chip id.
function threadChipIds(command: MessageCommand): ReadonlyMap<string, ThreadId> {
  const ids = new Map<string, ThreadId>();
  for (const record of command.context?.records ?? []) {
    if (typeof record !== "object" || record === null) continue;
    const { kind, contextId, threadId } = record as Record<string, unknown>;
    if (kind === "thread" && typeof contextId === "string" && typeof threadId === "string")
      ids.set(contextId, ThreadId.make(threadId));
  }
  return ids;
}

/**
 * Like `userDirectedSubthreads`, and a leading chip naming a child the user started this way
 * sends the message on to that child's conversation instead of starting a new one.
 */
export const resolveUserDirectedSubthreads = Effect.fn("UserDirectedSubthreads.resolve")(function* <
  E,
>(
  command: MessageCommand,
  thread: OrchestrationV2AppThread,
  readThread: (threadId: ThreadId) => Effect.Effect<MemberThread | null, E>,
) {
  if (!mayDirectSubthreads(command, thread)) return null;
  const chips = threadChipIds(command);
  const members = new Map<string, MemberThread>();
  if (chips.size > 0) {
    const leading = leadingComposerAddressees(command.text, (contextId) => chips.has(contextId));
    for (const target of leading.targets) {
      if (target.kind !== "thread") continue;
      const child = yield* readThread(chips.get(target.contextId)!);
      if (
        child !== null &&
        child.deletedAt === null &&
        child.archivedAt === null &&
        child.createdBy === "user" &&
        child.lineage.relationshipToParent === "subagent" &&
        child.lineage.parentThreadId === thread.id
      )
        members.set(target.contextId, child);
    }
  }
  return directTargets(command, members);
});

/** A model chip names no effort, so its child starts at the one the user fixed for that model. */
export const withChipEfforts = (
  readSettings: Effect.Effect<Pick<ServerSettings, "modelEffortDefaults">>,
) =>
  Effect.flatMap((direct: ReturnType<typeof directTargets>) =>
    direct === null
      ? Effect.succeed(null)
      : Effect.map(readSettings, (settings) => ({
          ...direct,
          targets: direct.targets.map((target) =>
            target.member === null
              ? {
                  ...target,
                  modelSelection: withModelEffortDefault(settings, target.modelSelection),
                }
              : target,
          ),
        })),
  );

function mayDirectSubthreads(command: MessageCommand, thread: OrchestrationV2AppThread) {
  return !(
    command.createdBy !== "user" ||
    (command.creationSource !== "web" && command.creationSource !== "mobile") ||
    command.guestMessageId !== undefined ||
    command.senderThreadId !== undefined ||
    command.notification !== undefined ||
    command.manualContinuationOfRunId !== undefined ||
    command.idleCompaction !== undefined ||
    !isListedThreadLineage(thread.lineage)
  );
}

function directTargets(command: MessageCommand, members: ReadonlyMap<string, MemberThread>) {
  const { targets, body } = leadingComposerAddressees(command.text, (contextId) =>
    members.has(contextId),
  );
  if (targets.length === 0) return null;
  return {
    body,
    targets: targets.map((target, index) => {
      const commandId = CommandId.make(`${command.commandId}:direct-child:${index}`);
      const member = target.kind === "thread" ? members.get(target.contextId)! : null;
      const modelSelection: ModelSelection =
        target.kind === "model"
          ? {
              instanceId: ProviderInstanceId.make(target.mention.instanceId),
              model: target.mention.model,
            }
          : member!.modelSelection;
      return {
        commandId,
        modelSelection,
        member,
        threadId: member?.id ?? derive.delegatedTaskThread({ commandId }),
        messageId: derive.delegatedTaskMessage({ commandId }),
        taskId: derive.delegatedTaskNode({ commandId }),
        turnItemId: derive.delegatedTaskTurnItem({ commandId }),
      };
    }),
  };
}

/** Leading model chips only; `resolveUserDirectedSubthreads` also continues members. */
export function userDirectedSubthreads(command: MessageCommand, thread: OrchestrationV2AppThread) {
  return mayDirectSubthreads(command, thread) ? directTargets(command, new Map()) : null;
}

/** The latest state of the run that `messageId` started, among events not yet written. */
export function pendingMessageRun(
  pending: ReadonlyArray<OrchestrationV2DomainEvent>,
  threadId: ThreadId,
  messageId: MessageId,
): OrchestrationV2Run | undefined {
  const runId = pending.findLast(
    (event) =>
      event.type === "message.updated" &&
      event.threadId === threadId &&
      event.payload.id === messageId,
  );
  if (runId?.type !== "message.updated" || runId.payload.runId == null) return undefined;
  const run = pending.findLast(
    (event) =>
      (event.type === "run.created" || event.type === "run.updated") &&
      event.payload.id === runId.payload.runId,
  );
  return run?.type === "run.created" || run?.type === "run.updated" ? run.payload : undefined;
}

export const dispatchUserDirectedSubthreads = Effect.fn(
  "Orchestrator.dispatchUserDirectedSubthreads",
)(function* (
  command: MessageCommand,
  parent: OrchestrationV2AppThread,
  direct: NonNullable<ReturnType<typeof userDirectedSubthreads>>,
  deps: {
    readonly ensureWithinTurnInputLimit: (
      command: MessageCommand,
      text: string,
    ) => Effect.Effect<void, OrchestratorV2Error>;
    readonly nextTurnItemOrdinal: (projection: {
      readonly thread: OrchestrationV2AppThread;
    }) => Effect.Effect<number, OrchestratorV2Error>;
    readonly subagentCount: (threadId: ThreadId) => Effect.Effect<number, OrchestratorV2Error>;
    readonly providerAdapters: ProviderAdapterRegistryV2Shape;
    readonly adapterError: (
      providerInstanceId: ProviderInstanceId,
      cause: ProviderAdapterRegistryV2Error,
    ) => OrchestratorV2Error;
    readonly userTurnItemId: (input: { readonly messageId: MessageId }) => TurnItemId;
    readonly emitEvent: <Event extends OrchestrationV2DomainEvent>(
      event: Omit<Event, "id">,
    ) => Effect.Effect<Event, OrchestratorV2Error>;
    readonly dispatchMessage: (
      command: MessageCommand,
    ) => Effect.Effect<unknown, OrchestratorV2Error>;
    /** The run a message dispatched in this command created, from its pending events. */
    readonly pendingRun: (
      threadId: ThreadId,
      messageId: MessageId,
    ) => Effect.Effect<OrchestrationV2Run | undefined>;
    readonly fail: (cause: string) => OrchestratorV2Error;
  },
): Effect.fn.Return<undefined, OrchestratorV2Error> {
  yield* deps.ensureWithinTurnInputLimit(command, command.text);
  if (
    parent.deletedAt !== null ||
    parent.archivedAt !== null ||
    direct.targets.length > 8 ||
    (direct.body.length === 0 && command.attachments.length === 0)
  ) {
    return yield* deps.fail(
      "Direct subthreads need an open parent, a task, and at most eight models.",
    );
  }
  if (
    command.attachments.length > 0 &&
    (command.directChildAttachments?.length !== direct.targets.length ||
      command.directChildAttachments.some(
        (attachments) => attachments.length !== command.attachments.length,
      ))
  ) {
    return yield* deps.fail("The attachments could not be prepared for the direct subthreads.");
  }
  const now = yield* DateTime.now;
  const emitEvent = deps.emitEvent;
  if (parent.settledOverride !== null || parent.settledAt !== null) {
    yield* emitEvent({
      type: "thread.unsettled",
      threadId: parent.id,
      providerInstanceId: parent.providerInstanceId,
      occurredAt: now,
      payload: {
        ...parent,
        settledOverride: null,
        settledAt: null,
        unsettledAt: now,
        updatedAt: now,
      },
    });
  }
  let ordinal = yield* deps.nextTurnItemOrdinal({ thread: parent });
  const message: OrchestrationV2ConversationMessage = {
    createdBy: "user",
    creationSource: command.creationSource,
    id: command.messageId,
    threadId: parent.id,
    runId: null,
    nodeId: null,
    role: "user",
    text: command.text,
    attachments: command.attachments,
    ...(command.context === undefined ? {} : { context: command.context }),
    streaming: false,
    createdAt: now,
    updatedAt: now,
  };
  yield* emitEvent({
    type: "message.updated",
    threadId: parent.id,
    occurredAt: now,
    payload: message,
  });
  const baseItem = {
    threadId: parent.id,
    runId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    startedAt: now,
    updatedAt: now,
  };
  yield* emitEvent({
    type: "turn-item.updated",
    threadId: parent.id,
    occurredAt: now,
    payload: {
      ...baseItem,
      id: deps.userTurnItemId({ messageId: command.messageId }),
      nodeId: null,
      ordinal: ordinal++,
      status: "completed",
      title: null,
      completedAt: now,
      type: "user_message",
      directSubthreads: true,
      inputIntent: "turn_start",
      messageId: message.id,
      text: message.text,
      attachments: message.attachments,
      ...(message.context === undefined ? {} : { context: message.context }),
      createdBy: "user",
      creationSource: command.creationSource,
    } satisfies OrchestrationV2TurnItem,
  });
  let count = yield* deps.subagentCount(parent.id);
  for (const [index, target] of direct.targets.entries()) {
    const adapter = yield* deps.providerAdapters
      .get(target.modelSelection.instanceId)
      .pipe(Effect.mapError((cause) => deps.adapterError(target.modelSelection.instanceId, cause)));
    const title =
      target.member?.title ??
      subagentThreadTitle({
        parentTitle: parent.title,
        prompt: replaceComposerContextReferences(direct.body, (reference) =>
          reference.kind === "response" ? "" : reference.label,
        ),
        ordinal: ++count,
      });
    if (target.member === null) {
      yield* emitEvent({
        type: "thread.created",
        threadId: target.threadId,
        driver: adapter.driver,
        providerInstanceId: target.modelSelection.instanceId,
        occurredAt: now,
        payload: makeSubagentChildThread({
          parentThread: parent,
          childThreadId: target.threadId,
          parentNodeId: target.taskId,
          activeProviderThreadId: null,
          providerInstanceId: target.modelSelection.instanceId,
          modelSelection: target.modelSelection,
          title,
          now,
          createdBy: "user",
          creationSource: command.creationSource,
        }),
      });
    }
    const childAttachments = command.directChildAttachments?.[index] ?? [];
    const childContext = remapComposerContextAttachments(
      command.context,
      command.attachments,
      childAttachments,
    );
    const dispatchChild = deps.dispatchMessage({
      type: "message.dispatch",
      createdBy: "user",
      creationSource: command.creationSource,
      commandId: target.commandId,
      threadId: target.threadId,
      messageId: target.messageId,
      text: direct.body,
      attachments: childAttachments,
      ...(childContext === undefined ? {} : { context: childContext }),
      modelSelection: target.modelSelection,
      // A member that is still working takes the message after its current turn.
      dispatchMode: { type: target.member === null ? "start_immediately" : "queue_after_active" },
    });
    // A new child runs once its card exists; a member's card is bound to the run it queues.
    let continuedRun: OrchestrationV2Run | undefined;
    if (target.member !== null) {
      yield* dispatchChild;
      continuedRun = yield* deps.pendingRun(target.threadId, target.messageId);
      if (continuedRun === undefined)
        return yield* deps.fail("The message could not be sent to that subthread.");
      continuedRun = { ...continuedRun, delegatedTaskId: target.taskId };
      yield* emitEvent({
        type: "run.updated",
        threadId: target.threadId,
        runId: continuedRun.id,
        occurredAt: now,
        payload: continuedRun,
      });
    }
    const status: OrchestrationV2Subagent["status"] =
      continuedRun?.status === "queued" ? "pending" : "running";
    const task: OrchestrationV2Subagent = {
      id: target.taskId,
      threadId: parent.id,
      runId: null,
      parentNodeId: target.taskId,
      origin: "app_owned",
      createdBy: "user",
      driver: adapter.driver,
      providerInstanceId: target.modelSelection.instanceId,
      providerThreadId: null,
      childThreadId: target.threadId,
      nativeTaskRef: null,
      prompt: direct.body,
      title,
      model: target.modelSelection.model,
      modelSelection: target.modelSelection,
      completionDelivery: { state: "disposed", observedByRunId: null },
      status,
      result: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
    };
    const node: OrchestrationV2ExecutionNode = {
      id: task.id,
      threadId: parent.id,
      runId: null,
      parentNodeId: null,
      rootNodeId: task.id,
      kind: "subagent",
      status,
      countsForRun: false,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: now,
      completedAt: null,
    };
    const scope = {
      threadId: parent.id,
      nodeId: task.id,
      driver: adapter.driver,
      providerInstanceId: task.providerInstanceId,
      occurredAt: now,
    };
    yield* emitEvent({ ...scope, type: "node.updated", payload: node });
    yield* emitEvent({ ...scope, type: "subagent.updated", payload: task });
    yield* emitEvent({
      ...scope,
      type: "turn-item.updated",
      payload: {
        ...baseItem,
        id: target.turnItemId,
        nodeId: task.id,
        ordinal: ordinal++,
        status: task.status,
        title,
        completedAt: null,
        type: "subagent",
        subagentId: task.id,
        origin: task.origin,
        driver: task.driver,
        providerInstanceId: task.providerInstanceId,
        childThreadId: target.threadId,
        prompt: direct.body,
        result: null,
      } satisfies OrchestrationV2TurnItem,
    });
    if (target.member === null) yield* dispatchChild;
  }
});
