import type { MessageId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Command, OrchestrationV2DomainEvent, OrchestrationV2ThreadProjection, OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { isSlashCommand } from "@t3tools/shared/composerTrigger";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { OrchestratorV2Error } from "./Orchestrator.ts";

type MessageCommand = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;

interface SteerIntoRunInput {
  readonly command: MessageCommand;
  readonly projection: OrchestrationV2ThreadProjection;
  readonly modelSelection: OrchestrationV2ThreadProjection["runs"][number]["modelSelection"];
  readonly targetRunId: OrchestrationV2ThreadProjection["runs"][number]["id"];
  readonly messageId: MessageId;
  readonly text: string;
  readonly context?: MessageCommand["context"];
  readonly attachments: MessageCommand["attachments"];
  readonly createdBy: MessageCommand["createdBy"];
  readonly creationSource: MessageCommand["creationSource"];
  readonly senderThreadId?: MessageCommand["senderThreadId"];
  readonly forceRestart: false;
  readonly steerOnly: true;
}

/**
 * A `steerOnly` message joins its target run as an active steer, or the dispatch fails. Its
 * follow-up, sent when the provider did not take it, cancels its steer instead of a new turn.
 */
export const dispatchSteerOnly = Effect.fn("Orchestrator.dispatchSteerOnly")(function* (
  command: MessageCommand,
  projection: OrchestrationV2ThreadProjection,
  deps: {
    readonly getTurnItem: (input: {
      readonly threadId: ThreadId;
      readonly itemId: TurnItemId;
    }) => Effect.Effect<OrchestrationV2TurnItem | null, OrchestratorV2Error>;
    readonly userTurnItemId: (input: { readonly messageId: MessageId }) => TurnItemId;
    readonly emitEvent: <Event extends OrchestrationV2DomainEvent>(
      event: Omit<Event, "id">,
    ) => Effect.Effect<Event, OrchestratorV2Error>;
    readonly steerIntoRun: (
      input: SteerIntoRunInput,
    ) => Effect.Effect<unknown, OrchestratorV2Error>;
    readonly refuse: (cause: string) => OrchestratorV2Error;
  },
): Effect.fn.Return<undefined, OrchestratorV2Error> {
  const now = yield* DateTime.now;
  if (command.steerFollowUpOfRunId !== undefined) {
    const item = yield* deps.getTurnItem({
      threadId: command.threadId,
      itemId: deps.userTurnItemId({ messageId: command.messageId }),
    });
    const run = projection.runs.find((candidate) => candidate.id === item?.runId);
    if (
      item?.type === "user_message" &&
      item.runId === command.steerFollowUpOfRunId &&
      (item.status === "pending" || item.status === "completed")
    ) {
      yield* deps.emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: item.runId,
        ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
        ...(run === undefined ? {} : { providerInstanceId: run.providerInstanceId }),
        occurredAt: now,
        payload: { ...item, status: "cancelled", completedAt: now, updatedAt: now },
      });
      return;
    }
    yield* deps.emitEvent({
      type: "thread.metadata-updated",
      threadId: command.threadId,
      occurredAt: now,
      payload: projection.thread,
    });
    return;
  }
  if (command.dispatchMode.type !== "steer_active") {
    return yield* deps.refuse("A steer-only message must name the run it steers.");
  }
  if (
    command.freshContext === true ||
    command.outputSchema !== undefined ||
    command.delegatedCompletion !== undefined ||
    command.notification !== undefined ||
    isSlashCommand(command)
  ) {
    return yield* deps.refuse("This message cannot join a running turn.");
  }
  const targetRunId = command.dispatchMode.targetRunId;
  const target = projection.runs.find((run) => run.id === targetRunId);
  if (
    target === undefined ||
    target.status !== "running" ||
    !projection.providerTurns.some(
      (turn) => turn.runAttemptId === target.activeAttemptId && turn.status === "running",
    ) ||
    projection.thread.archivedAt !== null ||
    projection.thread.deletedAt !== null
  ) {
    return yield* deps.refuse(`Run ${targetRunId} has no running turn to steer.`);
  }
  yield* deps.steerIntoRun({
    command,
    projection,
    modelSelection: target.modelSelection,
    targetRunId,
    messageId: command.messageId,
    text: command.text,
    ...(command.context ? { context: command.context } : {}),
    attachments: command.attachments,
    createdBy: command.createdBy,
    creationSource: command.creationSource,
    ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
    forceRestart: false,
    steerOnly: true,
  });
});
