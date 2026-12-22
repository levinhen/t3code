import type { LegendListRef } from "@legendapp/list/react";
import type { NodeId } from "@t3tools/contracts";

import {
  type MessagesTimelineRow,
  TIMELINE_MINIMAP_TARGET_OFFSET,
} from "../chat/MessagesTimeline.logic";

export const isAnswerRow = (row: MessagesTimelineRow, taskId: NodeId): boolean =>
  row.kind === "event" &&
  row.projectedItem.item.type === "subagent" &&
  row.projectedItem.item.subagentId === taskId;

const FLASH_MS = 1500;

/** Scrolls to the answer, then rings its bubble once so the eye finds it. */
export async function showAnswerRow(
  list: LegendListRef | null,
  index: number,
  taskId: NodeId,
): Promise<void> {
  if (list === null) return;
  await list.scrollToIndex({
    index,
    animated: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    viewOffset: TIMELINE_MINIMAP_TARGET_OFFSET,
  });
  const row = list
    .getScrollableNode()
    ?.querySelector(`[data-member-answer="${CSS.escape(taskId)}"]`)
    ?.closest<HTMLElement>("[data-thread-speaker]");
  if (!row) return;
  row.dataset.threadFlash = "";
  setTimeout(() => delete row.dataset.threadFlash, FLASH_MS);
}
