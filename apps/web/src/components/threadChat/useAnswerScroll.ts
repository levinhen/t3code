import type { NodeId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffectEvent, useLayoutEffect } from "react";

import {
  requestAnswer,
  showThreadMembers,
  useAnswerRequest,
  useThreadMemberFilter,
} from "~/state/threadMembers";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import { isAnswerRow } from "./showAnswerRow";

/** Hands an answer asked for elsewhere to `show` once it is listed, which can end the filter. */
export function useAnswerScroll(
  threadRef: ScopedThreadRef | null,
  rows: ReadonlyArray<MessagesTimelineRow>,
  show: (index: number, taskId: NodeId) => void,
): void {
  const request = useAnswerRequest(threadRef);
  const filter = useThreadMemberFilter(threadRef);
  const answerRequested = useEffectEvent((taskId: NodeId, filtered: boolean) => {
    if (threadRef === null) return;
    const index = rows.findIndex((row) => isAnswerRow(row, taskId));
    if (index === -1 && filtered) {
      showThreadMembers(threadRef, []);
      return;
    }
    requestAnswer(threadRef, null);
    if (index !== -1) show(index, taskId);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the request comes from the composer, a card or a pill outside this list, and can need the rows a filter hid to be back first
  useLayoutEffect(() => {
    if (request !== null) answerRequested(request.taskId, filter !== null);
  }, [request, filter]);
}
