import type {
  AssistantCitation,
  ModelSelection,
  NodeId,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShell,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { leadingComposerAddressees } from "@t3tools/shared/composerModelMentions";
import * as DateTime from "effect/DateTime";

import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import { isDirectUserSubagentTurnItem } from "@t3tools/client-runtime/state/subagentRuntime";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";

/** The thread's own agent. Every other member is named by the model the user addressed. */
export const HOST_MEMBER = "host";
export type ThreadMemberKey = string;

type ModelRef = Pick<ModelSelection, "instanceId" | "model">;

export const memberKeyOf = (selection: { readonly instanceId: string; readonly model: string }) =>
  `${selection.instanceId}/${selection.model}`;

export interface ThreadMember extends ModelRef {
  readonly key: ThreadMemberKey;
  /** The threads the user started for the model, oldest first; empty for the thread's own agent. */
  readonly threadIds: ReadonlyArray<ThreadId>;
  /** The one a plain `@` continues; null when every one is archived, and for the own agent. */
  readonly currentThreadId: ThreadId | null;
}

/** Everyone in a thread the user talks to more than one model in. */
export interface ThreadMembers {
  /** The thread's own agent, then the others in the order they joined. */
  readonly list: ReadonlyArray<ThreadMember>;
  readonly keyByThread: ReadonlyMap<ThreadId, ThreadMemberKey>;
}

type ChildShell = Pick<
  OrchestrationV2ThreadShell,
  "id" | "createdBy" | "createdAt" | "lineage" | "modelSelection" | "archivedAt" | "deletedAt"
>;
type MemberTask = Pick<
  OrchestrationV2Subagent,
  | "runId"
  | "origin"
  | "createdBy"
  | "childThreadId"
  | "modelSelection"
  | "providerInstanceId"
  | "model"
  | "startedAt"
>;

/** A card the user started by addressing a model, as `UserDirectedSubthreads` writes it. */
export const isMemberTask = (
  task: Pick<MemberTask, "runId" | "origin" | "createdBy" | "childThreadId">,
): boolean =>
  task.runId === null &&
  task.origin === "app_owned" &&
  task.createdBy === "user" &&
  task.childThreadId !== null;

/** The card in the parent thread that a run of a member's thread answers. */
export function runTaskId(
  thread: ThreadStructure["thread"],
  run: ThreadStructure["runs"][number],
): NodeId | null {
  // The run a member started with names no task: its thread was forked from that one.
  const { forkedFrom } = thread;
  return run.delegatedTaskId ?? (forkedFrom?.type === "node" ? forkedFrom.nodeId : null);
}

const letters = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, "");
/** How much of a quote has to match, in letters: past it, markdown may differ from what it shows. */
const QUOTE_MATCH_LENGTH = 24;

/** The card a quoted answer stands on, by its message while the member's thread is loaded. */
export function quotedTaskId(
  tasks: ReadonlyArray<Pick<OrchestrationV2Subagent, "id" | "childThreadId" | "result">>,
  citation: Pick<AssistantCitation, "threadId" | "messageId" | "text">,
  member: Pick<ThreadStructure, "thread" | "runs" | "visibleTurnItems"> | undefined,
): NodeId | null {
  const own = tasks.filter((task) => task.childThreadId === citation.threadId);
  const runId = member?.visibleTurnItems.find(
    ({ item }) => item.type === "assistant_message" && item.messageId === citation.messageId,
  )?.item.runId;
  const run = member?.runs.find((candidate) => candidate.id === runId);
  const byMessage = member && run ? runTaskId(member.thread, run) : null;
  if (byMessage !== null && own.some((task) => task.id === byMessage)) return byMessage;
  if (own.length <= 1) return own[0]?.id ?? null;
  const quoted = letters(citation.text).slice(0, QUOTE_MATCH_LENGTH);
  return own.findLast((task) => letters(task.result ?? "").includes(quoted))?.id ?? null;
}

/** Whether pending work is a member answering the user, which its own bubble shows. */
export function isMemberWork(
  members: ThreadMembers | null,
  task: { readonly runId?: RunId | undefined; readonly childThreadId?: ThreadId | undefined },
): boolean {
  return (
    task.runId === undefined &&
    task.childThreadId !== undefined &&
    members?.keyByThread.has(task.childThreadId) === true
  );
}

/** Null while the thread's own agent is the only one the user has talked to in it. */
export function deriveThreadMembers(
  thread: { readonly id: ThreadId; readonly modelSelection: ModelRef },
  children: ReadonlyArray<ChildShell>,
  tasks: ReadonlyArray<MemberTask>,
): ThreadMembers | null {
  const found = new Map<ThreadId, { model: ModelRef; at: number; open: boolean }>();
  // A shell can load after the thread, so the thread's own record of the child stands in for it.
  for (const task of tasks) {
    if (!isMemberTask(task) || task.childThreadId === null || found.has(task.childThreadId))
      continue;
    const model =
      task.modelSelection ??
      (task.model === null ? null : { instanceId: task.providerInstanceId, model: task.model });
    if (model === null) continue;
    found.set(task.childThreadId, {
      model,
      at: task.startedAt === null ? 0 : DateTime.toEpochMillis(task.startedAt),
      open: true,
    });
  }
  for (const child of children) {
    if (
      child.createdBy !== "user" ||
      child.deletedAt !== null ||
      child.lineage.relationshipToParent !== "subagent" ||
      child.lineage.parentThreadId !== thread.id
    )
      continue;
    found.set(child.id, {
      model: child.modelSelection,
      at: DateTime.toEpochMillis(child.createdAt),
      open: child.archivedAt === null,
    });
  }
  if (found.size === 0) return null;
  const keyByThread = new Map<ThreadId, ThreadMemberKey>();
  const byKey = new Map<
    ThreadMemberKey,
    { model: ModelRef; threadIds: ThreadId[]; currentThreadId: ThreadId | null }
  >();
  for (const [threadId, { model, open }] of [...found].sort(([, a], [, b]) => a.at - b.at)) {
    const key = memberKeyOf(model);
    keyByThread.set(threadId, key);
    const member = byKey.get(key) ?? { model, threadIds: [], currentThreadId: null };
    member.threadIds.push(threadId);
    if (open) member.currentThreadId = threadId;
    byKey.set(key, member);
  }
  const { instanceId, model } = thread.modelSelection;
  return {
    list: [
      { key: HOST_MEMBER, instanceId, model, threadIds: [], currentThreadId: null },
      ...[...byKey].map(([key, member]) => ({
        key,
        instanceId: member.model.instanceId,
        model: member.model.model,
        threadIds: member.threadIds,
        currentThreadId: member.currentThreadId,
      })),
    ],
    keyByThread,
  };
}

// Tones the shared avatar and name colors come in, closest to each provider's own logo.
const PROVIDER_TONES: Readonly<Record<string, number>> = {
  claudeAgent: 1,
  antigravity: 0,
  codex: 2,
  cursor: 5,
};
const TONE_COUNT = 10;

/** One color per member: its provider's, or the next free one when another member has that. */
export function memberTones(drivers: ReadonlyArray<string | undefined>): ReadonlyArray<number> {
  const taken = new Set<number>();
  return drivers.map((driver) => {
    let tone = (driver === undefined ? undefined : PROVIDER_TONES[driver]) ?? 3;
    for (let tried = 0; taken.has(tone) && tried < TONE_COUNT; tried += 1)
      tone = (tone + 1) % TONE_COUNT;
    taken.add(tone);
    return tone;
  });
}

export function sameThreadMembers(a: ThreadMembers | null, b: ThreadMembers | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.list.length === b.list.length &&
    a.list.every((member, index) => {
      const other = b.list[index]!;
      return (
        member.key === other.key &&
        member.instanceId === other.instanceId &&
        member.model === other.model &&
        member.currentThreadId === other.currentThreadId &&
        member.threadIds.join() === other.threadIds.join()
      );
    })
  );
}

/** Thread chips a message carries, by chip id. */
function threadChips(context: { readonly records: ReadonlyArray<unknown> } | undefined) {
  const chips = new Map<string, string>();
  for (const record of context?.records ?? []) {
    if (typeof record !== "object" || record === null) continue;
    const { kind, contextId, threadId } = record as Record<string, unknown>;
    if (kind === "thread" && typeof contextId === "string" && typeof threadId === "string")
      chips.set(contextId, threadId);
  }
  return chips;
}

/** Who a user's message went to, read from its leading mentions as the server routes them. */
export function messageRecipients(
  message: {
    readonly text: string;
    readonly context?: { readonly records: ReadonlyArray<unknown> } | undefined;
  },
  members: ThreadMembers,
): ReadonlyArray<ThreadMemberKey> {
  const chips = threadChips(message.context);
  const keyOfChip = (contextId: string) =>
    members.keyByThread.get(chips.get(contextId) as ThreadId);
  const { targets } = leadingComposerAddressees(
    message.text,
    (contextId) => keyOfChip(contextId) !== undefined,
  );
  const known = new Set(members.list.map((member) => member.key));
  const host = memberKeyOf(members.list[0]!);
  const keys = targets.map((target) => {
    if (target.kind === "thread") return keyOfChip(target.contextId)!;
    const key = memberKeyOf(target.mention);
    // A model without a thread of its own here was the thread's own agent when this went out.
    return (key === host && !target.mention.fresh) || !known.has(key) ? HOST_MEMBER : key;
  });
  return keys.length === 0 ? [HOST_MEMBER] : [...new Set(keys)];
}

/**
 * How one timeline row sits in the chat. Consecutive rows of the thread's own agent share a
 * bubble; a member's turn is one row and so a whole bubble.
 */
export interface ChatBubble {
  readonly speaker: ThreadMemberKey;
  /** First and last row of its bubble. */
  readonly start: boolean;
  readonly end: boolean;
  /** First bubble in a row from this speaker, which names it, and the last, which shows its face. */
  readonly named: boolean;
  readonly faced: boolean;
  /** Wider than a bubble can be, so it stands on the wall by itself. */
  readonly bare: boolean;
  /** On a row that names the speaker or shows its face: the run that says which model it was. */
  readonly runId: RunId | null;
}

type RowRole =
  | { readonly speaker: ThreadMemberKey; readonly bare: boolean; readonly whole: boolean }
  | { readonly speaker: null };

function rowRole(row: MessagesTimelineRow, members: ThreadMembers): RowRole {
  if (row.kind === "message" && row.message.role !== "assistant") return { speaker: null };
  if (row.kind === "event" && row.projectedItem.item.type === "subagent") {
    const { item } = row.projectedItem;
    if (isDirectUserSubagentTurnItem(item) && item.childThreadId !== null) {
      const speaker = members.keyByThread.get(item.childThreadId);
      return speaker === undefined ? { speaker: null } : { speaker, bare: false, whole: true };
    }
  }
  return {
    speaker: HOST_MEMBER,
    bare: row.kind === "html-render" || row.kind === "mcp-app",
    whole: false,
  };
}

/** The run a row belongs to, when the row says. */
function rowRunId(row: MessagesTimelineRow): RunId | null {
  switch (row.kind) {
    case "turn-fold":
    case "attempt-fold":
    case "context-compaction":
      return row.runId;
    case "message":
    case "assistant-meta":
      return row.message.runId ?? null;
    case "work":
      return row.groupedEntries[0]?.runId ?? null;
    case "work-live":
      return row.entry.runId ?? null;
    case "event":
      return row.projectedItem.item.runId;
    default:
      return null;
  }
}

const bubbles = new Map<string, ChatBubble>();
/** One object per shape, so a memoized row keeps its props while others stream. */
function bubble(next: ChatBubble): ChatBubble {
  const key = `${next.speaker}\0${+next.start}${+next.end}${+next.named}${+next.faced}${+next.bare}${next.runId ?? ""}`;
  const known = bubbles.get(key);
  if (known !== undefined) return known;
  bubbles.set(key, next);
  return next;
}

export function deriveChatBubbles(
  rows: ReadonlyArray<MessagesTimelineRow>,
  members: ThreadMembers,
): ReadonlyMap<string, ChatBubble> {
  const result = new Map<string, ChatBubble>();
  const roles = rows.map((row) => rowRole(row, members));
  const joins = (left: RowRole | undefined, right: RowRole | undefined) =>
    left !== undefined &&
    right !== undefined &&
    left.speaker !== null &&
    left.speaker === right.speaker &&
    right.speaker !== null &&
    !left.bare &&
    !right.bare &&
    !left.whole &&
    !right.whole;
  // Rows such as "Working" name no run, so they take the one of the rows they share a bubble with.
  const runAt = (from: number, step: 1 | -1) => {
    for (let index = from; ; index += step) {
      const runId = rowRunId(rows[index]!);
      if (runId !== null) return runId;
      const [left, right] = step === 1 ? [index, index + 1] : [index - 1, index];
      if (!joins(roles[left], roles[right])) return null;
    }
  };
  roles.forEach((role, index) => {
    if (role.speaker === null) return;
    const previous = roles[index - 1];
    const next = roles[index + 1];
    const start = !joins(previous, role);
    const end = !joins(role, next);
    result.set(
      rows[index]!.id,
      bubble({
        speaker: role.speaker,
        start,
        end,
        named: previous?.speaker !== role.speaker,
        faced: next?.speaker !== role.speaker,
        bare: role.bare,
        runId: start ? runAt(index, 1) : end ? runAt(index, -1) : null,
      }),
    );
  });
  return result;
}

/** Holds one map while its bubbles stay the same, so streaming text does not re-render every row. */
export function createChatBubblesProjector() {
  let previous: ReadonlyMap<string, ChatBubble> = new Map();
  return (rows: ReadonlyArray<MessagesTimelineRow>, members: ThreadMembers) => {
    const next = deriveChatBubbles(rows, members);
    const same =
      next.size === previous.size && [...next].every(([id, shape]) => previous.get(id) === shape);
    if (!same) previous = next;
    return previous;
  };
}

/** The rows a filter leaves: what the chosen members said, and what the user said to any of them. */
export function filterChatRows(
  rows: MessagesTimelineRow[],
  members: ThreadMembers,
  shown: ReadonlySet<ThreadMemberKey>,
): MessagesTimelineRow[] {
  return rows.filter((row) => {
    if (row.kind === "message" && row.message.role === "user")
      return messageRecipients(row.message, members).some((key) => shown.has(key));
    return shown.has(rowRole(row, members).speaker ?? HOST_MEMBER);
  });
}

/** Which members' messages the timeline shows, and what each hidden one had last answered. */
export interface ThreadMemberFilter {
  readonly shown: ReadonlyArray<ThreadMemberKey>;
  /** Time of a hidden member's latest answer when it was hidden, to count newer ones. */
  readonly seenUntil: Readonly<Record<ThreadMemberKey, number>>;
}

export type ThreadAnswerTimes = ReadonlyMap<ThreadMemberKey, ReadonlyArray<number>>;

/** Null shows everyone, as does naming everyone or no one still in the thread. */
export function nextMemberFilter(
  current: ThreadMemberFilter | null,
  shown: ReadonlyArray<ThreadMemberKey>,
  members: ThreadMembers,
  answers: ThreadAnswerTimes,
): ThreadMemberFilter | null {
  const keep = members.list.filter((member) => shown.includes(member.key));
  if (keep.length === 0 || keep.length === members.list.length) return null;
  const hidden = members.list.filter((member) => !keep.includes(member));
  const listed = new Set(members.list.map((member) => member.key));
  return {
    // A model the user just wrote to for the first time joins the thread a moment later.
    shown: [...keep.map((member) => member.key), ...shown.filter((key) => !listed.has(key))],
    seenUntil: Object.fromEntries(
      hidden.map(({ key }) => [
        key,
        current?.seenUntil[key] ?? Math.max(0, ...(answers.get(key) ?? [])),
      ]),
    ),
  };
}

/** Answers that arrived for each hidden member since it was hidden. */
export function unseenAnswerCounts(
  filter: ThreadMemberFilter | null,
  members: ThreadMembers,
  answers: ThreadAnswerTimes,
): ReadonlyMap<ThreadMemberKey, number> {
  const counts = new Map<ThreadMemberKey, number>();
  if (filter === null) return counts;
  for (const { key } of members.list) {
    if (filter.shown.includes(key)) continue;
    const until = filter.seenUntil[key] ?? 0;
    const count = (answers.get(key) ?? []).filter((at) => at > until).length;
    if (count > 0) counts.set(key, count);
  }
  return counts;
}
