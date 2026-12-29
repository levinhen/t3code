import { CommandId, type MessageId, ThreadId, type TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { type OrchestrationV2AppThread, type OrchestrationV2Command, type OrchestrationV2ConversationMessage, type OrchestrationV2DomainEvent, type OrchestrationV2ExecutionNode, type OrchestrationV2Run, type OrchestrationV2Subagent, type OrchestrationV2ThreadShell, type OrchestrationV2TurnItem, isListedThreadLineage, isOrchestrationV2WorkActive } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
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
import type { ProjectionStoreV2Shape } from "./ProjectionStore.ts";
import type {
  ProviderAdapterRegistryV2Error,
  ProviderAdapterRegistryV2Shape,
} from "./ProviderAdapterRegistry.ts";

type MessageCommand = Extract<OrchestrationV2Command, { type: "message.dispatch" }>;

type MemberThread = Pick<
  OrchestrationV2ThreadShell,
  | "id"
  | "title"
  | "lineage"
  | "createdBy"
  | "createdAt"
  | "modelSelection"
  | "archivedAt"
  | "deletedAt"
>;

/** Members by the addressee that names them: a thread chip's id, or a model. */
type Members = ReadonlyMap<string, MemberThread>;

const chipKey = (contextId: string) => `chip:${contextId}`;
const modelKey = (selection: { readonly instanceId: string; readonly model: string }) =>
  `model:${selection.instanceId}/${selection.model}`;

/** The agent the thread itself runs, which its own model's name addresses. */
const hostSelection = (command: MessageCommand, thread: OrchestrationV2AppThread) =>
  command.modelSelection ?? thread.modelSelection;

interface ThreadChip {
  readonly threadId: ThreadId;
  /** Sends the message to that child even when an agent started it. */
  readonly directs: boolean;
}

/** Thread chips the composer attached, by chip id. */
export function threadChips(
  command: Pick<MessageCommand, "context">,
): ReadonlyMap<string, ThreadChip> {
  const chips = new Map<string, ThreadChip>();
  for (const record of command.context?.records ?? []) {
    if (typeof record !== "object" || record === null) continue;
    const { kind, contextId, threadId, directs } = record as Record<string, unknown>;
    if (kind === "thread" && typeof contextId === "string" && typeof threadId === "string")
      chips.set(contextId, { threadId: ThreadId.make(threadId), directs: directs === true });
  }
  return chips;
}

/**
 * Who a message's leading chips address: the thread's own agent by its model's name, the latest
 * open child the user started for a model that way, a child a thread chip names, or a new child
 * for a model with none yet or one asked for as new. A child an agent started is addressed only by
 * a chip that `directs`. Null when no chip leads the message.
 */
export const resolveUserDirectedSubthreads = Effect.fn("UserDirectedSubthreads.resolve")(function* <
  E,
>(
  command: MessageCommand,
  thread: OrchestrationV2AppThread,
  threads: {
    readonly getThreadShell: (threadId: ThreadId) => Effect.Effect<MemberThread | null, E>;
    readonly listAppOwnedChildThreadIds: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<ThreadId>, E>;
  },
) {
  if (!mayDirectSubthreads(command, thread)) return null;
  const chips = threadChips(command);
  const leading = leadingComposerAddressees(command.text, (contextId) => chips.has(contextId));
  if (leading.targets.length === 0) return null;
  const readMember = (threadId: ThreadId, agentStarted = false) =>
    threads
      .getThreadShell(threadId)
      .pipe(
        Effect.map((child) =>
          child !== null &&
          child.deletedAt === null &&
          child.archivedAt === null &&
          (child.createdBy === "user" || agentStarted) &&
          child.lineage.relationshipToParent === "subagent" &&
          child.lineage.parentThreadId === thread.id
            ? child
            : null,
        ),
      );
  const members = new Map<string, MemberThread>();
  const host = modelKey(hostSelection(command, thread));
  const continued = new Set<string>();
  for (const target of leading.targets) {
    if (target.kind === "thread") {
      const chip = chips.get(target.contextId)!;
      const child = yield* readMember(chip.threadId, chip.directs);
      if (child !== null) members.set(chipKey(target.contextId), child);
    } else if (!target.mention.fresh && modelKey(target.mention) !== host) {
      continued.add(modelKey(target.mention));
    }
  }
  if (continued.size > 0) {
    const childIds = new Set(yield* threads.listAppOwnedChildThreadIds(thread.id));
    for (const childId of childIds) {
      const child = yield* readMember(childId);
      if (child === null) continue;
      const key = modelKey(child.modelSelection);
      const known = members.get(key);
      if (
        continued.has(key) &&
        (known === undefined ||
          DateTime.toEpochMillis(known.createdAt) <= DateTime.toEpochMillis(child.createdAt))
      )
        members.set(key, child);
    }
  }
  return directTargets(command, thread, members);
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

function directTargets(
  command: MessageCommand,
  thread: OrchestrationV2AppThread,
  members: Members,
) {
  const { targets, body } = leadingComposerAddressees(command.text, (contextId) =>
    members.has(chipKey(contextId)),
  );
  if (targets.length === 0) return null;
  const hostModel = hostSelection(command, thread);
  const seen = new Set<ThreadId>();
  let host = false;
  const children = targets.flatMap((target, index) => {
    if (
      target.kind === "model" &&
      !target.mention.fresh &&
      modelKey(target.mention) === modelKey(hostModel)
    ) {
      host = true;
      return [];
    }
    const member =
      target.kind === "thread"
        ? members.get(chipKey(target.contextId))!
        : target.mention.fresh
          ? null
          : (members.get(modelKey(target.mention)) ?? null);
    if (member !== null) {
      if (seen.has(member.id)) return [];
      seen.add(member.id);
    }
    const commandId = CommandId.make(`${command.commandId}:direct-child:${index}`);
    const modelSelection: ModelSelection =
      member?.modelSelection ??
      (target.kind === "model"
        ? {
            instanceId: ProviderInstanceId.make(target.mention.instanceId),
            model: target.mention.model,
          }
        : hostModel);
    return [
      {
        commandId,
        modelSelection,
        member,
        threadId: member?.id ?? derive.delegatedTaskThread({ commandId }),
        messageId: derive.delegatedTaskMessage({ commandId }),
        taskId: derive.delegatedTaskNode({ commandId }),
        turnItemId: derive.delegatedTaskTurnItem({ commandId }),
      },
    ];
  });
  return { body, host, targets: children };
}

/** The models a message's leading chips name, without looking up which children they continue. */
export function directedModelSelections(
  command: MessageCommand,
  thread: OrchestrationV2AppThread,
): ReadonlyArray<ModelSelection> {
  const host = hostSelection(command, thread);
  const direct = mayDirectSubthreads(command, thread)
    ? directTargets(command, thread, new Map())
    : null;
  if (direct === null) return [host];
  return [...(direct.host ? [host] : []), ...direct.targets.map((target) => target.modelSelection)];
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

/** The run a message steered into, among events not yet written; undefined when it got its own. */
function steeredRunId(
  pending: ReadonlyArray<OrchestrationV2DomainEvent>,
  threadId: ThreadId,
  messageId: MessageId,
) {
  for (const event of pending)
    if (
      event.type === "turn-item.updated" &&
      event.threadId === threadId &&
      event.payload.type === "user_message" &&
      event.payload.messageId === messageId &&
      event.payload.inputIntent === "steer"
    )
      return event.payload.runId ?? undefined;
  return undefined;
}

/** The turn a member is on and its card in the parent, while that card still awaits the answer. */
const memberTurnCard = Effect.fn("UserDirectedSubthreads.memberTurnCard")(function* (
  store: Pick<ProjectionStoreV2Shape, "getThreadRecords">,
  parentThreadId: ThreadId,
  memberThreadId: ThreadId,
) {
  const child = yield* store.getThreadRecords(memberThreadId, ["runs"], {
    runStatuses: ["running", "waiting"],
  });
  const run = child.runs.toSorted((a, b) => b.ordinal - a.ordinal)[0];
  const taskId =
    run?.delegatedTaskId ??
    (child.thread.forkedFrom?.type === "node" ? child.thread.forkedFrom.nodeId : undefined);
  if (run === undefined || taskId === undefined) return undefined;
  const { turnItems } = yield* store.getThreadRecords(parentThreadId, ["turnItems"], {
    turnItemNodeIds: [taskId],
    turnItemTypes: ["subagent"],
  });
  const item = turnItems.find(
    (row) =>
      row.type === "subagent" &&
      row.runId === null &&
      row.childThreadId === memberThreadId &&
      isOrchestrationV2WorkActive(row.status),
  );
  return item === undefined ? undefined : { runId: run.id, item };
});

export const dispatchUserDirectedSubthreads = Effect.fn(
  "Orchestrator.dispatchUserDirectedSubthreads",
)(function* (
  command: MessageCommand,
  parent: OrchestrationV2AppThread,
  direct: NonNullable<ReturnType<typeof directTargets>>,
  deps: {
    readonly ensureWithinTurnInputLimit: (
      command: MessageCommand,
      text: string,
    ) => Effect.Effect<void, OrchestratorV2Error>;
    readonly nextTurnItemOrdinal: (projection: {
      readonly thread: OrchestrationV2AppThread;
    }) => Effect.Effect<number, OrchestratorV2Error>;
    readonly subagentCount: (threadId: ThreadId) => Effect.Effect<number, OrchestratorV2Error>;
    readonly projections: Pick<ProjectionStoreV2Shape, "getThreadRecords">;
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
    /** Sends the message itself to the thread's own agent, as when no chip leads it. */
    readonly dispatchToHost: Effect.Effect<void, OrchestratorV2Error>;
    readonly pendingEvents: Effect.Effect<ReadonlyArray<OrchestrationV2DomainEvent>>;
    readonly fail: (cause: unknown) => OrchestratorV2Error;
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
  const emitEvent = deps.emitEvent;
  let ordinal = yield* deps.nextTurnItemOrdinal({ thread: parent });
  if (direct.host) {
    yield* deps.dispatchToHost;
    const run = pendingMessageRun(yield* deps.pendingEvents, parent.id, command.messageId);
    // A new run numbers its items in its own range, and the cards follow the message there.
    if (run !== undefined) ordinal = Math.max(ordinal, run.ordinal * 1_000_000 + 1);
  }
  const now = yield* DateTime.now;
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
  if (!direct.host) {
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
  }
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
    const turn =
      target.member === null
        ? undefined
        : yield* memberTurnCard(deps.projections, parent.id, target.threadId).pipe(
            Effect.mapError(deps.fail),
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
      // A member that is still working takes the message into its turn when its provider can.
      ...(turn === undefined ? {} : { deliveryIntent: "auto" as const }),
      dispatchMode: { type: target.member === null ? "start_immediately" : "queue_after_active" },
    });
    // A new child runs once its card exists; a member's card is bound to the run it queues.
    let continuedRun: OrchestrationV2Run | undefined;
    if (target.member !== null) {
      yield* dispatchChild;
      const pending = yield* deps.pendingEvents;
      if (
        turn !== undefined &&
        steeredRunId(pending, target.threadId, target.messageId) === turn.runId
      ) {
        // The turn it joined answers on that turn's card, so the card moves below this message.
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: parent.id,
          ...(turn.item.nodeId === null ? {} : { nodeId: turn.item.nodeId }),
          driver: adapter.driver,
          providerInstanceId: target.modelSelection.instanceId,
          occurredAt: now,
          payload: { ...turn.item, ordinal: ordinal++, updatedAt: now },
        });
        continue;
      }
      continuedRun = pendingMessageRun(pending, target.threadId, target.messageId);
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
