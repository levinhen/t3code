import type { RunId } from "@t3tools/contracts/baseSchemas";
import { isCompactionCommandMessage, type OrchestrationV2ConversationMessage, type OrchestrationV2Run, type OrchestrationV2RunStatus } from "@t3tools/contracts/orchestrationV2";

/** A run as one that never started, which the prompt suggestion passes over like a Steer's. */
export function asUnstarted<
  Run extends { readonly status: OrchestrationV2RunStatus; readonly startedAt: unknown },
>(run: Run): Run {
  return { ...run, status: "cancelled", startedAt: null };
}

/**
 * A bare `/compact` leaves the conversation where it was, so the suggestion of the turn before it
 * stays offered: while the latest run is one, every such run reads as never started. Otherwise the
 * runs keep their identity, so streamed messages don't re-render the composer.
 */
export function compactionsAsUnstarted(
  latestRunId: RunId | undefined,
  runs: ReadonlyArray<OrchestrationV2Run>,
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
) {
  const latest = runs.find((run) => run.id === latestRunId);
  const latestMessage =
    latest === undefined
      ? undefined
      : messages.findLast((message) => message.id === latest.userMessageId);
  if (latestMessage === undefined || !isCompactionCommandMessage(latestMessage)) {
    return { runs, latestRunCompacts: false };
  }
  const compactionMessageIds = new Set(
    messages.flatMap((message) => (isCompactionCommandMessage(message) ? [message.id] : [])),
  );
  return {
    runs: runs.map((run) => (compactionMessageIds.has(run.userMessageId) ? asUnstarted(run) : run)),
    latestRunCompacts: true,
  };
}
