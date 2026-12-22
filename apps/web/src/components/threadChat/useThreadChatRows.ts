import type { ScopedThreadRef } from "@t3tools/contracts";
import { useLayoutEffect, useState } from "react";

import { showThreadMembers, useThreadMemberFilter, useThreadMembers } from "~/state/threadMembers";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import { createChatBubblesProjector, filterChatRows, type ChatBubble } from "./threadChat.logic";
import { type ThreadSpeakers, useThreadSpeakers } from "./threadSpeakers";

export interface ThreadChatRows {
  readonly rows: MessagesTimelineRow[];
  /** How each row sits in its speaker's bubble; null while the thread has one model. */
  readonly bubbles: ReadonlyMap<string, ChatBubble> | null;
  readonly speakers: ThreadSpeakers | null;
}

/** The timeline's rows as a chat between several models, with the member filter applied. */
export function useThreadChatRows(
  threadRef: ScopedThreadRef | null,
  allRows: MessagesTimelineRow[],
  options: {
    readonly showAll: boolean;
    /** The request to show one cited message, which the filter may hide. */
    readonly citationKey: string | null;
  },
): ThreadChatRows {
  const { citationKey } = options;
  const environmentId = threadRef?.environmentId;
  const threadId = threadRef?.threadId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a citation arrives through the URL or another window, with no handler here to turn the filter off in
  useLayoutEffect(() => {
    if (environmentId !== undefined && threadId !== undefined && citationKey !== null)
      showThreadMembers({ environmentId, threadId }, []);
  }, [environmentId, threadId, citationKey]);
  const members = useThreadMembers(threadRef);
  const speakers = useThreadSpeakers(threadRef);
  const filter = useThreadMemberFilter(threadRef);
  const [project] = useState(createChatBubblesProjector);
  if (members === null) return { rows: allRows, bubbles: null, speakers: null };
  const rows =
    filter === null || options.showAll
      ? allRows
      : filterChatRows(allRows, members, new Set(filter.shown));
  return { rows, bubbles: project(rows, members), speakers };
}
