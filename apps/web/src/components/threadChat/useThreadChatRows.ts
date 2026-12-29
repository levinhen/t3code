import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { Atom } from "effect/reactivity";
import { useLayoutEffect, useState } from "react";

import { showThreadMembers, useThreadMemberFilter, useThreadMembers } from "~/state/threadMembers";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import {
  createChatRepliesProjector,
  filterChatRows,
  type ChatReply,
  type ThreadMembers,
} from "./threadChat.logic";
import { hostSpeakersAtom, type ThreadSpeakers, useThreadSpeakers } from "./threadSpeakers";

const HOST_ALONE: ThreadMembers = { list: [], keyByThread: new Map() };
const NO_HOST_ATOM = Atom.make<ThreadSpeakers | null>(null);

export interface ThreadChatRows {
  readonly rows: MessagesTimelineRow[];
  /** How each row sits in its speaker's reply; null in a timeline that is not a chat. */
  readonly replies: ReadonlyMap<string, ChatReply> | null;
  readonly speakers: ThreadSpeakers | null;
}

/** The timeline's rows as a chat with the models that talk in it, with the member filter applied. */
export function useThreadChatRows(
  threadRef: ScopedThreadRef | null,
  allRows: MessagesTimelineRow[],
  options: {
    /** The thread's own model, in a timeline that reads as a chat. */
    readonly host: Pick<ModelSelection, "instanceId" | "model"> | null;
    readonly environmentId: EnvironmentId;
    readonly showAll: boolean;
    /** The request to show one cited message, which the filter may hide. */
    readonly citationKey: string | null;
  },
): ThreadChatRows {
  const { citationKey, host } = options;
  const environmentId = threadRef?.environmentId;
  const threadId = threadRef?.threadId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a citation arrives through the URL or another window, with no handler here to turn the filter off in
  useLayoutEffect(() => {
    if (environmentId !== undefined && threadId !== undefined && citationKey !== null)
      showThreadMembers({ environmentId, threadId }, []);
  }, [environmentId, threadId, citationKey]);
  const members = useThreadMembers(threadRef);
  const speakers = useThreadSpeakers(threadRef);
  const hostAlone = useAtomValue(
    host === null ? NO_HOST_ATOM : hostSpeakersAtom(options.environmentId, host),
  );
  const filter = useThreadMemberFilter(threadRef);
  const [project] = useState(createChatRepliesProjector);
  if (members === null)
    return {
      rows: allRows,
      replies: hostAlone === null ? null : project(allRows, HOST_ALONE),
      speakers: hostAlone,
    };
  const rows =
    filter === null || options.showAll
      ? allRows
      : filterChatRows(allRows, members, new Set(filter.shown));
  return { rows, replies: project(rows, members), speakers };
}
