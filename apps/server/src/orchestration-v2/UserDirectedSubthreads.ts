import {
  CommandId,
  type MessageId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
  ProviderInstanceId,
  type ThreadId,
  type TurnItemId,
  isListedThreadLineage,
} from "@t3tools/contracts";
import { remapComposerContextAttachments } from "@t3tools/shared/composerContextReferences";
import { leadingComposerModelMentions } from "@t3tools/shared/composerModelMentions";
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

export function userDirectedSubthreads(command: MessageCommand, thread: OrchestrationV2AppThread) {
  if (
    command.createdBy !== "user" ||
    (command.creationSource !== "web" && command.creationSource !== "mobile") ||
    command.guestMessageId !== undefined ||
    command.senderThreadId !== undefined ||
    command.notification !== undefined ||
    command.manualContinuationOfRunId !== undefined ||
    command.idleCompaction !== undefined ||
    !isListedThreadLineage(thread.lineage)
  )
    return null;
  const { targets, body } = leadingComposerModelMentions(command.text);
  if (targets.length === 0) return null;
  return {
    body,
    targets: targets.map((target, index) => {
      const commandId = CommandId.make(`${command.commandId}:direct-child:${index}`);
      const modelSelection: ModelSelection = {
        instanceId: ProviderInstanceId.make(target.instanceId),
        model: target.model,
      };
      return {
        commandId,
        modelSelection,
        threadId: derive.delegatedTaskThread({ commandId }),
        messageId: derive.delegatedTaskMessage({ commandId }),
        taskId: derive.delegatedTaskNode({ commandId }),
        turnItemId: derive.delegatedTaskTurnItem({ commandId }),
      };
    }),
  };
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
    const title = subagentThreadTitle({
      parentTitle: parent.title,
      prompt: direct.body,
      ordinal: ++count,
    });
    const child = makeSubagentChildThread({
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
    });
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
      childThreadId: child.id,
      nativeTaskRef: null,
      prompt: direct.body,
      title,
      model: target.modelSelection.model,
      modelSelection: target.modelSelection,
      completionDelivery: { state: "disposed", observedByRunId: null },
      status: "running",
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
      status: "running",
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
    yield* emitEvent({
      type: "thread.created",
      threadId: child.id,
      driver: adapter.driver,
      providerInstanceId: task.providerInstanceId,
      occurredAt: now,
      payload: child,
    });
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
        childThreadId: child.id,
        prompt: direct.body,
        result: null,
      } satisfies OrchestrationV2TurnItem,
    });
    const childAttachments = command.directChildAttachments?.[index] ?? [];
    const childContext = remapComposerContextAttachments(
      command.context,
      command.attachments,
      childAttachments,
    );
    yield* deps.dispatchMessage({
      type: "message.dispatch",
      createdBy: "user",
      creationSource: command.creationSource,
      commandId: target.commandId,
      threadId: child.id,
      messageId: target.messageId,
      text: direct.body,
      attachments: childAttachments,
      ...(childContext === undefined ? {} : { context: childContext }),
      modelSelection: target.modelSelection,
      dispatchMode: { type: "start_immediately" },
    });
  }
});
