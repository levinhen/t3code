import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";

import {
  deriveMemberStatus,
  type MemberStatus,
  sameMemberStatus,
} from "../components/threadChat/memberStatus";
import {
  deriveThreadMembers,
  HOST_MEMBER,
  isMemberTask,
  nextMemberFilter,
  quotedTaskId,
  sameThreadMembers,
  type ThreadAnswerTimes,
  type ThreadMemberFilter,
  type ThreadMemberKey,
  type ThreadMembers,
  unseenAnswerCounts,
} from "../components/threadChat/threadChat.logic";
import { draftRecipients } from "../components/threadChat/recipients";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { designScreenNamesAtom } from "./designs";
import { environmentThreadDetails, environmentThreadShells } from "./threads";

export const threadMembersAtom = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  let previous: ThreadMembers | null = null;
  return Atom.make((get): ThreadMembers | null => {
    const projection = get(environmentThreadDetails.quietThreadAtom(ref))?.projection;
    if (projection === undefined) return null;
    const next = deriveThreadMembers(
      projection.thread,
      get(environmentThreadShells.environmentThreadsAtom(ref.environmentId)),
      projection.subagents,
      get(designScreenNamesAtom(key)),
    );
    if (!sameThreadMembers(previous, next)) previous = next;
    return previous;
  }).pipe(Atom.withLabel(`web-thread-members:${key}`));
});

const NO_ANSWERS: ThreadAnswerTimes = new Map();
const answersAtom = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  let previous = { signature: "", answers: NO_ANSWERS };
  return Atom.make((get): ThreadAnswerTimes => {
    const projection = get(environmentThreadDetails.quietThreadAtom(ref))?.projection;
    const members = get(threadMembersAtom(key));
    if (projection === undefined || members === null) return NO_ANSWERS;
    const answers = new Map<ThreadMemberKey, number[]>();
    const add = (member: ThreadMemberKey | undefined, at: DateTime.Utc | null) => {
      if (member === undefined || at === null) return;
      answers.set(member, [...(answers.get(member) ?? []), DateTime.toEpochMillis(at)]);
    };
    for (const run of projection.runs) add(HOST_MEMBER, run.completedAt);
    for (const task of projection.subagents)
      if (isMemberTask(task) && task.childThreadId !== null)
        add(members.keyByThread.get(task.childThreadId), task.completedAt);
    const signature = JSON.stringify([...answers]);
    if (signature !== previous.signature) previous = { signature, answers };
    return previous.answers;
  }).pipe(Atom.withLabel(`web-thread-answers:${key}`));
});

const statusAtom = Atom.family((key: string) => {
  let previous: MemberStatus | null = null;
  return Atom.make((get): MemberStatus | null => {
    const projection = get(
      environmentThreadDetails.quietThreadAtom(parseThreadKey(key)),
    )?.projection;
    const next = projection === undefined ? null : deriveMemberStatus(projection);
    if (!sameMemberStatus(previous, next)) previous = next;
    return previous;
  }).pipe(Atom.withLabel(`web-thread-member-status:${key}`));
});

const filterAtom = Atom.family((key: string) =>
  Atom.make<ThreadMemberFilter | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`web-thread-member-filter:${key}`),
  ),
);

export interface MemberTaskState {
  readonly id: NodeId;
  readonly member: ThreadMemberKey;
  /** The member's own thread, where it works on this. */
  readonly threadId: ThreadId;
  readonly phase: "working" | "answered" | "stopped";
}

const NO_TASKS: ReadonlyArray<MemberTaskState> = [];
const tasksAtom = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  let previous = NO_TASKS;
  return Atom.make((get): ReadonlyArray<MemberTaskState> => {
    const projection = get(environmentThreadDetails.quietThreadAtom(ref))?.projection;
    const members = get(threadMembersAtom(key));
    if (projection === undefined || members === null) return NO_TASKS;
    const next = projection.subagents.flatMap((task): MemberTaskState[] => {
      const threadId = isMemberTask(task) ? task.childThreadId : null;
      const member = threadId === null ? undefined : members.keyByThread.get(threadId);
      if (threadId === null || member === undefined) return [];
      const phase =
        task.completedAt === null
          ? "working"
          : task.status === "completed"
            ? "answered"
            : "stopped";
      return [{ id: task.id, member, threadId, phase }];
    });
    const same =
      next.length === previous.length &&
      next.every((task, index) => {
        const known = previous[index]!;
        return task.id === known.id && task.member === known.member && task.phase === known.phase;
      });
    if (!same) previous = next;
    return previous;
  }).pipe(Atom.withLabel(`web-thread-member-tasks:${key}`));
});

const NO_COUNTS: ReadonlyMap<ThreadMemberKey, number> = new Map();
const unseenAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const members = get(threadMembersAtom(key));
    const filter = get(filterAtom(key));
    return members === null || filter === null
      ? NO_COUNTS
      : unseenAnswerCounts(filter, members, get(answersAtom(key)));
  }).pipe(Atom.withLabel(`web-thread-unseen-answers:${key}`)),
);

const answerRequestAtom = Atom.family((key: string) =>
  Atom.make<{ readonly taskId: NodeId } | null>(null).pipe(
    Atom.withLabel(`web-thread-answer-request:${key}`),
  ),
);

const NO_REQUEST_ATOM = Atom.make<{ readonly taskId: NodeId } | null>(null);
const NO_TASKS_ATOM = Atom.make(NO_TASKS);
const NO_STATUS_ATOM = Atom.make<MemberStatus | null>(null);
const NO_MEMBERS_ATOM = Atom.make<ThreadMembers | null>(null);
const NO_FILTER_ATOM = Atom.make<ThreadMemberFilter | null>(null);
const NO_COUNTS_ATOM = Atom.make(NO_COUNTS);

/** Everyone the user talks to in a thread; null while that is only the thread's own agent. */
export function useThreadMembers(ref: ScopedThreadRef | null): ThreadMembers | null {
  return useAtomValue(ref === null ? NO_MEMBERS_ATOM : threadMembersAtom(threadKey(ref)));
}

/** Whose messages the thread shows; null shows everyone's. Kept until the app reloads. */
export function useThreadMemberFilter(ref: ScopedThreadRef | null): ThreadMemberFilter | null {
  return useAtomValue(ref === null ? NO_FILTER_ATOM : filterAtom(threadKey(ref)));
}

/** Answers the filter hides that arrived since it was set. */
export function useUnseenAnswers(
  ref: ScopedThreadRef | null,
): ReadonlyMap<ThreadMemberKey, number> {
  return useAtomValue(ref === null ? NO_COUNTS_ATOM : unseenAtom(threadKey(ref)));
}

/** What the agent of one thread is doing; null until that thread loads. */
export function useMemberStatus(ref: ScopedThreadRef | null): MemberStatus | null {
  return useAtomValue(ref === null ? NO_STATUS_ATOM : statusAtom(threadKey(ref)));
}

/** What the user asked members for, oldest first. */
export function useMemberTasks(ref: ScopedThreadRef | null): ReadonlyArray<MemberTaskState> {
  return useAtomValue(ref === null ? NO_TASKS_ATOM : tasksAtom(threadKey(ref)));
}

/** The answer a click elsewhere asks the timeline to scroll to. */
export function useAnswerRequest(ref: ScopedThreadRef | null) {
  return useAtomValue(ref === null ? NO_REQUEST_ATOM : answerRequestAtom(threadKey(ref)));
}

/** Scrolls the open thread to what a member answered; null takes the request back. */
export function requestAnswer(ref: ScopedThreadRef, taskId: NodeId | null): void {
  appAtomRegistry.set(answerRequestAtom(threadKey(ref)), taskId === null ? null : { taskId });
}

/** Scrolls to a quoted answer when a member gave it in the thread the user reads. */
export function requestQuotedAnswer(
  viewed: ScopedThreadRef | null,
  citation: Pick<AssistantCitation, "environmentId" | "threadId" | "messageId" | "text">,
): boolean {
  if (viewed === null || viewed.environmentId !== citation.environmentId) return false;
  const projectionOf = (threadId: ThreadId) =>
    appAtomRegistry.get(
      environmentThreadDetails.quietThreadAtom(scopeThreadRef(viewed.environmentId, threadId)),
    )?.projection;
  const taskId = quotedTaskId(
    projectionOf(viewed.threadId)?.subagents.filter(isMemberTask) ?? [],
    citation,
    projectionOf(citation.threadId),
  );
  if (taskId === null) return false;
  requestAnswer(viewed, taskId);
  return true;
}

export function readThreadMembers(ref: ScopedThreadRef): ThreadMembers | null {
  return appAtomRegistry.get(threadMembersAtom(threadKey(ref)));
}

/** Shows only these members' messages. Naming no one, or everyone, turns the filter off. */
export function showThreadMembers(
  ref: ScopedThreadRef,
  shown: ReadonlyArray<ThreadMemberKey>,
): void {
  const key = threadKey(ref);
  const members = appAtomRegistry.get(threadMembersAtom(key));
  const filter = filterAtom(key);
  appAtomRegistry.set(
    filter,
    members === null
      ? null
      : nextMemberFilter(
          appAtomRegistry.get(filter),
          shown,
          members,
          appAtomRegistry.get(answersAtom(key)),
        ),
  );
}

/** Shows the answers a message is about to get, when the thread's filter hides any of them. */
export function revealRecipients(
  ref: ScopedThreadRef,
  message: string,
  threadContexts: ReadonlyArray<ThreadContextRecord>,
): void {
  const members = readThreadMembers(ref);
  const filter = appAtomRegistry.get(filterAtom(threadKey(ref)));
  if (members === null || filter === null) return;
  const chips = new Map(threadContexts.map((record) => [record.contextId, record.threadId]));
  const { named } = draftRecipients(message, members, chips);
  const keys = named.length === 0 ? [HOST_MEMBER] : named.map((recipient) => recipient.key);
  if (keys.some((key) => !filter.shown.includes(key)))
    showThreadMembers(ref, [...filter.shown, ...keys]);
}
