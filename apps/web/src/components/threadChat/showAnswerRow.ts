import type { LegendListRef } from "@legendapp/list/react";
import type { NodeId } from "@t3tools/contracts/baseSchemas";

import {
  type MessagesTimelineRow,
  TIMELINE_MINIMAP_TARGET_OFFSET,
} from "../chat/MessagesTimeline.logic";

export const isAnswerRow = (row: MessagesTimelineRow, taskId: NodeId): boolean =>
  row.kind === "event" &&
  row.projectedItem.item.type === "subagent" &&
  row.projectedItem.item.subagentId === taskId;

const FLASH_MS = 1500;

/** Scrolls to the answer, then tints it once so the eye finds it. */
export async function showAnswerRow(
  list: LegendListRef | null,
  index: number,
  taskId: NodeId,
): Promise<void> {
  if (list === null) return;
  const animated = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  await list.scrollToIndex({ index, animated, viewOffset: TIMELINE_MINIMAP_TARGET_OFFSET });
  const scroller = list.getScrollableNode();
  const row = scroller
    ?.querySelector(`[data-member-answer="${CSS.escape(taskId)}"]`)
    ?.closest<HTMLElement>("[data-thread-speaker]");
  if (!scroller || !row) return;
  // The list stops before the space under its last row, which leaves that row behind the composer.
  scroller.scrollBy({
    top:
      row.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top -
      TIMELINE_MINIMAP_TARGET_OFFSET,
    behavior: animated ? "smooth" : "instant",
  });
  row.dataset.threadFlash = "";
  setTimeout(() => delete row.dataset.threadFlash, FLASH_MS);
}
