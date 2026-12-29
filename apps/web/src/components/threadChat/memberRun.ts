import type { NodeId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem, OrchestrationV2Run, OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";

import type { MessageResolver } from "~/i18n/messages";
import { deriveTimelineEntriesFromVisibleTurnItems } from "~/session-logic";
import { liveWorkEntryLabel } from "../chat/MessagesTimeline.logic";
import { runTaskId } from "./threadChat.logic";

const STEP_TYPES: ReadonlySet<string> = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "dynamic_tool",
  "web_search",
  "subagent",
]);

export interface MemberRun {
  readonly run: OrchestrationV2Run;
  readonly items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  /** Tool calls and other work, counting what the server left out until it is opened. */
  readonly steps: number;
  /** Its last words: the answer once it ends, progress until then. */
  readonly text: Extract<
    OrchestrationV2ProjectedTurnItem["item"],
    { readonly type: "assistant_message" }
  > | null;
}

/** The turn a member's thread ran for one message of the user's; null while it is not loaded. */
export function memberRunFor(
  projection: OrchestrationV2ThreadProjection | null,
  taskId: NodeId,
): MemberRun | null {
  if (projection === null) return null;
  const run = projection.runs.find(
    (candidate) => runTaskId(projection.thread, candidate) === taskId,
  );
  if (run === undefined) return null;
  const items = projection.visibleTurnItems.filter(({ item }) => item.runId === run.id);
  let steps = 0;
  let text: MemberRun["text"] = null;
  for (const { item } of items) {
    if (STEP_TYPES.has(item.type)) steps += 1;
    steps += item.deferredWork?.itemCount ?? 0;
    if (item.type === "assistant_message" && item.text.trim() !== "") text = item;
  }
  return { run, items, steps, text };
}

/** What a working member is doing, as a live tool row words it; null while it only writes. */
export function memberActionLabel(
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  workspaceRoot: string | undefined,
  resolve: MessageResolver,
): string | null {
  const last = items.at(-1);
  if (last === undefined || last.item.type === "user_message") return null;
  const entry = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [last],
    optimisticMessages: [],
    resolve,
  }).at(-1);
  return entry?.kind === "work"
    ? liveWorkEntryLabel(entry.entry, workspaceRoot, true, resolve)
    : null;
}

/** The part of the member's thread to show under its answer: the turn, without what stands there. */
export function memberRunProjection(
  projection: OrchestrationV2ThreadProjection,
  { run, items, text }: MemberRun,
): OrchestrationV2ThreadProjection {
  return {
    ...projection,
    runs: [run],
    visibleTurnItems: items.filter(
      ({ item }) => item.type !== "user_message" && item.id !== text?.id,
    ),
  };
}
