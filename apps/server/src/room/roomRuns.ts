import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadShell,
  RunId,
  ThreadId,
} from "@t3tools/contracts";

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

type ContinuedRun = Pick<
  OrchestrationV2Run,
  "id" | "restartContinuationOfRunId" | "usageLimitContinuationOfRunId"
>;

/** Whether `runId` is `rootRunId` or an automatic continuation (restart, usage-limit resume) of it. */
export function continuesRun(
  runs: ReadonlyArray<ContinuedRun>,
  runId: RunId,
  rootRunId: RunId,
): boolean {
  const byId = new Map(runs.map((run) => [run.id, run] as const));
  let current = byId.get(runId);
  for (let hops = 0; current !== undefined && hops <= runs.length; hops++) {
    if (current.id === rootRunId) return true;
    const previous = current.restartContinuationOfRunId ?? current.usageLimitContinuationOfRunId;
    current = previous === undefined ? undefined : byId.get(previous);
  }
  return false;
}
