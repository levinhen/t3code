import type {
  MessageId,
  OrchestrationV2Run,
  OrchestrationV2ThreadShell,
  RoomDeliveryId,
  RoomId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";

export interface RunOwnerDelivery {
  readonly id: RoomDeliveryId;
  readonly roomId: RoomId;
  readonly threadId: ThreadId;
  readonly generation: number;
  readonly messageId: MessageId;
}

export interface RoomRunOwner {
  readonly roomId: RoomId;
  readonly threadId: ThreadId;
  readonly generation: number;
  readonly deliveryId: RoomDeliveryId;
}

type OwnedRun = Pick<
  OrchestrationV2Run,
  "id" | "userMessageId" | "restartContinuationOfRunId" | "usageLimitContinuationOfRunId"
>;

/**
 * The room and member generation a run works for: the run a delivery's message started, or an
 * automatic continuation of one (a restart or a usage-limit resume). A manual continuation or a
 * delegated task's wake is someone else's turn, so it belongs to no room.
 */
export function roomRunOwner(
  runs: ReadonlyArray<OwnedRun>,
  deliveries: ReadonlyArray<RunOwnerDelivery>,
  runId: RunId,
): RoomRunOwner | null {
  const byId = new Map(runs.map((run) => [run.id, run] as const));
  const byMessage = new Map(deliveries.map((delivery) => [delivery.messageId, delivery] as const));
  let run = byId.get(runId);
  for (let hops = 0; run !== undefined && hops <= runs.length; hops++) {
    const delivery = byMessage.get(run.userMessageId);
    if (delivery !== undefined) {
      return {
        roomId: delivery.roomId,
        threadId: delivery.threadId,
        generation: delivery.generation,
        deliveryId: delivery.id,
      };
    }
    const previous = run.restartContinuationOfRunId ?? run.usageLimitContinuationOfRunId;
    run = previous === undefined ? undefined : byId.get(previous);
  }
  return null;
}

const LIVE_STATUSES: ReadonlySet<OrchestrationV2ThreadShell["status"]> = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);

/** No run going or queued and nothing waiting on the user, so a delivery starts a turn at once. */
export function isMemberIdle(
  shell: Pick<OrchestrationV2ThreadShell, "activeRunId" | "status" | "pendingRuntimeRequest">,
): boolean {
  return (
    shell.activeRunId === null &&
    !LIVE_STATUSES.has(shell.status) &&
    shell.pendingRuntimeRequest === null
  );
}

export interface CheckoutMember {
  readonly threadId: ThreadId;
  readonly handle: string;
  /** Members with the same key work in the same directory. */
  readonly checkoutKey: string;
  readonly writer: boolean;
  /** Working, queued, or about to get a delivery. */
  readonly busy: boolean;
}

export const checkoutKeyOf = (
  shell: Pick<OrchestrationV2ThreadShell, "projectId" | "worktreePath">,
) => shell.worktreePath ?? `project:${shell.projectId}`;

export const isWriter = (shell: Pick<OrchestrationV2ThreadShell, "interactionMode">) =>
  shell.interactionMode !== "plan";

/** Another writer busy in the same checkout, which a writer waits for before it starts. */
export function writerBlocking(
  target: CheckoutMember,
  members: ReadonlyArray<CheckoutMember>,
): CheckoutMember | null {
  if (!target.writer) return null;
  return (
    members.find(
      (member) =>
        member.threadId !== target.threadId &&
        member.writer &&
        member.busy &&
        member.checkoutKey === target.checkoutKey,
    ) ?? null
  );
}

type ContextRun = Pick<
  OrchestrationV2Run,
  | "id"
  | "ordinal"
  | "status"
  | "startedAt"
  | "freshContext"
  | "providerThreadId"
  | "providerInstanceId"
>;

/**
 * Whether a delivery should send the rules and recent messages again: the member has none yet,
 * or since its last delivery its conversation was compacted, started fresh, or moved to another
 * provider session. When unsure, send them; they cost little next to a member that forgot them.
 */
export function needsReprime(input: {
  readonly anchorRunId: RunId | null;
  readonly runs: ReadonlyArray<ContextRun>;
  readonly compactedSinceAnchor: boolean;
}): boolean {
  if (input.anchorRunId === null || input.compactedSinceAnchor) return true;
  const anchor = input.runs.find((run) => run.id === input.anchorRunId);
  if (anchor === undefined) return true;
  const later = input.runs.filter((run) => run.ordinal > anchor.ordinal && run.startedAt !== null);
  return later.some(
    (run) =>
      run.freshContext === true ||
      run.providerInstanceId !== anchor.providerInstanceId ||
      (run.providerThreadId !== null &&
        anchor.providerThreadId !== null &&
        run.providerThreadId !== anchor.providerThreadId),
  );
}
