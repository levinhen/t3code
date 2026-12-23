import { isDirectUserSubagentTurnItem } from "@t3tools/client-runtime/state/subagentRuntime";

import type { TimelineEntry } from "../../session-logic";

/** A message to other models only: the thread's own agent has no turn for it. */
export function isAsideMessage(entry: TimelineEntry): boolean {
  const item = entry.kind === "message" ? entry.projectedItem?.item : undefined;
  return item?.type === "user_message" && item.directSubthreads === true;
}

/** Such a message, or what the models it went to answered. */
export function isAside(entry: TimelineEntry): boolean {
  return (
    isAsideMessage(entry) ||
    (entry.kind === "event" && isDirectUserSubagentTurnItem(entry.projectedItem.item))
  );
}

/** The asides that close the timeline, below a turn that may still be running. */
export function trailingAsides(
  entries: ReadonlyArray<TimelineEntry>,
): ReadonlyArray<TimelineEntry> {
  let start = entries.length;
  while (start > 0 && isAside(entries[start - 1]!)) start -= 1;
  return start === entries.length ? [] : entries.slice(start);
}

function entryRunId(entry: TimelineEntry) {
  switch (entry.kind) {
    case "message":
      return entry.message.runId ?? null;
    case "work":
      return entry.entry.runId ?? null;
    case "event":
      return entry.projectedItem.item.runId;
    case "proposed-plan":
      return entry.proposedPlan.runId;
    default:
      return entry.runId;
  }
}

/** A steer the agent has not taken yet; the timeline shows it last until then. */
const isWaitingSteer = (entry: TimelineEntry) =>
  entry.kind === "message" &&
  entry.message.inputIntent === "steer" &&
  (entry.optimistic === true || entry.projectedItem?.item.status === "pending");

function order(entries: ReadonlyArray<TimelineEntry>): ReadonlyArray<TimelineEntry> {
  if (!entries.some(isAside)) return entries;
  const ordered: TimelineEntry[] = [];
  let held: TimelineEntry[] = [];
  let runId: ReturnType<typeof entryRunId> = null;
  let moved = false;
  for (const entry of entries) {
    const entryRun = entryRunId(entry);
    const opensTurn =
      (entry.kind === "message" && entry.message.role === "user") ||
      (entry.kind === "work" && entry.entry.itemType === "notification" && entryRun !== runId);
    const waits =
      isAside(entry) ||
      isWaitingSteer(entry) ||
      (!opensTurn && entryRun === null && held.length > 0);
    if (waits) {
      held.push(entry);
    } else if (opensTurn) {
      ordered.push(...held, entry);
      held = [];
      runId = entryRun ?? runId;
    } else {
      moved ||= held.length > 0;
      ordered.push(entry);
      runId = entryRun ?? runId;
    }
  }
  return moved ? [...ordered, ...held] : entries;
}

const orderedBySource = new WeakMap<ReadonlyArray<TimelineEntry>, ReadonlyArray<TimelineEntry>>();

/**
 * What the user said to other models while the thread's own agent worked, and what they answered,
 * goes below that agent's turn instead of cutting it in two. The turn ends at the user's next
 * message to the agent. One array per source array: later projections are cached by it.
 */
export function keepTurnsWhole(
  entries: ReadonlyArray<TimelineEntry>,
): ReadonlyArray<TimelineEntry> {
  const known = orderedBySource.get(entries);
  if (known !== undefined) return known;
  const ordered = order(entries);
  orderedBySource.set(entries, ordered);
  return ordered;
}
