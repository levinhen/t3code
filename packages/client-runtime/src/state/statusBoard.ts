import type { NextStepOffer } from "@t3tools/contracts/backlog";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isUserDirectedMemberThread } from "@t3tools/contracts/forkUserDirectedMembers";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "../environment/scoped.ts";
import { threadKey } from "./entities.ts";
import { resolveThreadConnectionStatus, type EnvironmentThreadShell } from "./models.ts";
import { effectiveSnoozed, hasUnseenRunFailure } from "./threadSettled.ts";
import {
  isShownUnderParent,
  movedThreadCopyKeys,
  sidebarParentThreadRef,
  type IdleSubagentChildren,
} from "./threadShell.ts";
import { resolveThreadActivityTimestamp } from "./threadSort.ts";
import { hasUnseenCompletion } from "./threadStatus.ts";

/** `continue` is an idle thread whose latest run left a next step open; `idle` has none. */
export type StatusColumn = "attention" | "working" | "done" | "continue" | "idle";

export const STATUS_COLUMNS: ReadonlyArray<StatusColumn> = [
  "attention",
  "working",
  "done",
  "continue",
  "idle",
];

export interface StatusThreadCard {
  readonly kind: "thread";
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
  /** The thread it is nested under, for a sub shown on its own. */
  readonly parent: EnvironmentThreadShell | null;
  /** The next step the thread's latest run offered and the user has not acted on. */
  readonly nextStep: NextStepOffer | null;
  /** The family's subs that are not waiting on the user, folded into its top thread's card. */
  readonly subs: ReadonlyArray<EnvironmentThreadShell>;
  /** Finished subs the shell left out, counted with `subs`. */
  readonly unloadedSubCount: number;
}

/** A parent's subs that share a column. */
export interface StatusSubGroupCard {
  readonly kind: "subs";
  readonly key: string;
  readonly parentKey: string;
  readonly parent: EnvironmentThreadShell | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** Finished subs the shell left out: counted here, listed once the parent's family loads. */
  readonly unloadedCount: number;
  readonly unloadedFailedCount: number;
}

export type StatusCard = StatusThreadCard | StatusSubGroupCard;

export type StatusBoard = Readonly<Record<StatusColumn, ReadonlyArray<StatusCard>>>;

export function statusCardCount(card: StatusCard): number {
  return card.kind === "thread" ? 1 : card.threads.length + card.unloadedCount;
}

/** How many subs a thread card folds in. */
export function statusCardSubCount(card: StatusThreadCard): number {
  return card.subs.length + card.unloadedSubCount;
}

const keyOf = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** The project a card belongs to: a sub group goes by its parent, or by its first sub. */
export function statusCardProjectKey(card: StatusCard): string | null {
  const thread = card.kind === "thread" ? card.thread : (card.parent ?? card.threads[0] ?? null);
  return thread === null
    ? null
    : scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId));
}

/** The board with only one project's cards; a null key keeps them all. */
export function statusBoardForProject(board: StatusBoard, projectKey: string | null): StatusBoard {
  if (projectKey === null) return board;
  const filtered = {} as Record<StatusColumn, ReadonlyArray<StatusCard>>;
  for (const column of STATUS_COLUMNS) {
    filtered[column] = board[column].filter((card) => statusCardProjectKey(card) === projectKey);
  }
  return filtered;
}

/** Each environment's open next-step offers, by scoped thread key, for `buildStatusBoard`. */
export function nextStepOffersByThread(
  environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly offers: ReadonlyArray<NextStepOffer>;
  }>,
): ReadonlyMap<string, NextStepOffer> {
  return new Map(
    environments.flatMap(({ environmentId, offers }) =>
      offers.map(
        (offer) => [scopedThreadKey(scopeThreadRef(environmentId, offer.threadId)), offer] as const,
      ),
    ),
  );
}

const ACTIVE_RUNTIME_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

function latestRunSettled(thread: EnvironmentThreadShell): boolean {
  const run = thread.latestRun;
  if (run === null || ACTIVE_RUNTIME_STATUSES.has(run.status)) return false;
  return thread.runtime?.activeRunId !== run.runId;
}

/** The column a thread sits in, read in the order the thread lists read its status. */
export function resolveStatusColumn(thread: EnvironmentThreadShell): StatusColumn {
  if (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null ||
    (thread.pendingGuestMessageCount ?? 0) > 0
  ) {
    return "attention";
  }
  if (resolveThreadConnectionStatus(thread) !== null) return "idle";
  if (thread.memberActivity?.status === "working") return "working";
  if (thread.runtime !== null && ACTIVE_RUNTIME_STATUSES.has(thread.runtime.status)) {
    return "working";
  }
  // An idle session reads as waiting before remote work does, as in the thread lists.
  if (thread.runtime?.status !== "idle" && thread.remoteWorking) return "working";
  if (hasUnseenRunFailure(thread)) return "attention";
  if (backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks)) return "working";
  if (
    thread.interactionMode === "plan" &&
    thread.hasActionableProposedPlan &&
    latestRunSettled(thread)
  ) {
    return "attention";
  }
  const { latestRun, lastVisitedAt, memberActivity } = thread;
  if (hasUnseenCompletion({ latestRun, lastVisitedAt, memberActivity })) return "done";
  return "idle";
}

function activityMs(thread: EnvironmentThreadShell | null): number {
  const timestamp = thread === null ? null : resolveThreadActivityTimestamp(thread);
  const parsed = timestamp === null ? Number.NaN : Date.parse(timestamp);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

const byActivity = (left: EnvironmentThreadShell, right: EnvironmentThreadShell) =>
  activityMs(right) - activityMs(left);

function cardActivityMs(card: StatusCard): number {
  if (card.kind === "thread") return activityMs(card.thread);
  return card.threads.length === 0
    ? activityMs(card.parent)
    : Math.max(...card.threads.map(activityMs));
}

/** Subs fold into their family unless waiting for input or missing a listed parent.
 * A parked parent must never hide a question. A model the user addressed asks on the host card.
 */
export function buildStatusBoard(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly idleSubagents: ReadonlyMap<string, IdleSubagentChildren>;
  readonly hiddenThreadKeys: ReadonlySet<string>;
  /** Open next-step offers by scoped thread key; one counts only for the thread's latest run. */
  readonly nextSteps: ReadonlyMap<string, NextStepOffer>;
  readonly now: string;
}): StatusBoard {
  const movedCopies = movedThreadCopyKeys(input.threads);
  const live = input.threads.filter(
    (thread) =>
      thread.archivedAt === null &&
      thread.deletedAt === null &&
      !movedCopies.has(threadKey({ environmentId: thread.environmentId, threadId: thread.id })),
  );
  const byKey = new Map(live.map((thread) => [keyOf(thread), thread] as const));
  const parentOf = new Map<string, string>();
  for (const thread of live) {
    const ref = { environmentId: thread.environmentId, threadId: thread.id };
    if (!isShownUnderParent(ref, thread.lineage, input.delegatedUnderParent, thread.sidebarParent))
      continue;
    const parent = sidebarParentThreadRef(thread);
    if (parent === null) continue;
    const parentKey = scopedThreadKey(parent);
    if (parentKey !== keyOf(thread)) parentOf.set(keyOf(thread), parentKey);
  }
  const ancestorsOf = (key: string) => {
    const ancestors: string[] = [];
    const seen = new Set([key]);
    for (let next = parentOf.get(key); next !== undefined && !seen.has(next);) {
      ancestors.push(next);
      seen.add(next);
      next = parentOf.get(next);
    }
    return ancestors;
  };
  // Only the top thread of a family is parked or not: a finished sub settles itself, yet the
  // thread lists still show it under its open parent.
  const unparked = (key: string) => {
    const top = byKey.get(ancestorsOf(key).at(-1) ?? key);
    return (
      top === undefined ||
      (top.settledOverride !== "settled" && !effectiveSnoozed(top, { now: input.now }))
    );
  };

  const hidden = (thread: EnvironmentThreadShell) =>
    input.hiddenThreadKeys.has(
      threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
    );
  const memberRequests = new Map<string, "approval" | "user_input">();
  const listed = live.filter((thread) => {
    if (thread.lineage.sideChat === true || thread.lineage.workflowStep === true || hidden(thread))
      return false;
    if (thread.sidebarParent != null || !isUserDirectedMemberThread(thread.source)) return true;
    const host = parentOf.get(keyOf(thread));
    if (host === undefined) return true;
    const parent = byKey.get(host);
    if (parent === undefined || hidden(parent)) return true;
    if (thread.hasPendingApprovals) memberRequests.set(host, "approval");
    else if (thread.hasPendingUserInput && !memberRequests.has(host))
      memberRequests.set(host, "user_input");
    return false;
  });
  const listedKeys = new Set(listed.map(keyOf));
  const topOf = (key: string) => ancestorsOf(key).at(-1) ?? key;
  // A parent repeats its sub's request; the sub's own card already shows it.
  const representedRequests = new Set(
    listed
      .filter((thread) => thread.hasPendingApprovals || thread.hasPendingUserInput)
      .flatMap((thread) => ancestorsOf(keyOf(thread))),
  );

  const columns: Record<StatusColumn, StatusCard[]> = {
    attention: [],
    working: [],
    done: [],
    continue: [],
    idle: [],
  };
  const buckets = new Map<
    string,
    {
      column: StatusColumn;
      parentKey: string;
      threads: EnvironmentThreadShell[];
      unloadedCount: number;
      unloadedFailedCount: number;
    }
  >();
  const bucketFor = (column: StatusColumn, parentKey: string) => {
    const key = `${column}:${parentKey}`;
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = { column, parentKey, threads: [], unloadedCount: 0, unloadedFailedCount: 0 };
      buckets.set(key, bucket);
    }
    return bucket;
  };

  const families = new Map<
    string,
    { subs: EnvironmentThreadShell[]; unloadedCount: number; working: boolean }
  >();
  const familyOf = (topKey: string) => {
    let family = families.get(topKey);
    if (family === undefined) {
      family = { subs: [], unloadedCount: 0, working: false };
      families.set(topKey, family);
    }
    return family;
  };

  const nextStepOf = (thread: EnvironmentThreadShell) => {
    const offer = input.nextSteps.get(keyOf(thread));
    return offer !== undefined && offer.runId === thread.latestRun?.runId ? offer : null;
  };

  const tops: Array<{
    key: string;
    thread: EnvironmentThreadShell;
    column: StatusColumn;
    nextStep: NextStepOffer | null;
  }> = [];
  for (const listedThread of listed) {
    const key = keyOf(listedThread);
    const memberRequest = memberRequests.get(key);
    const thread =
      memberRequest !== undefined || representedRequests.has(key)
        ? { ...listedThread, pendingSubagentRequest: memberRequest ?? null }
        : listedThread;
    const nextStep = nextStepOf(thread);
    const resolved = resolveStatusColumn(thread);
    const column = resolved === "idle" && nextStep !== null ? "continue" : resolved;
    if (column !== "attention" && !unparked(key)) continue;
    const parentKey = parentOf.get(key);
    if (parentKey === undefined) {
      tops.push({ key, thread, column, nextStep });
    } else if (column !== "attention" && listedKeys.has(topOf(key))) {
      const family = familyOf(topOf(key));
      family.subs.push(thread);
      family.working ||= column === "working";
    } else {
      bucketFor(column, parentKey).threads.push(thread);
    }
  }

  for (const [parentKey, idle] of input.idleSubagents) {
    const parent = byKey.get(parentKey);
    if (parent === undefined || hidden(parent) || !unparked(parentKey)) continue;
    const unloaded = idle.threadKeys.filter((key) => !byKey.has(key));
    if (unloaded.length === 0) continue;
    if (listedKeys.has(topOf(parentKey))) {
      familyOf(topOf(parentKey)).unloadedCount += unloaded.length;
      continue;
    }
    const bucket = bucketFor("idle", parentKey);
    bucket.unloadedCount += unloaded.length;
    bucket.unloadedFailedCount += unloaded.filter((key) => idle.failedThreadKeys.has(key)).length;
  }

  for (const top of tops) {
    const family = families.get(top.key);
    // A family with a sub still at work is not ready to settle.
    const column = top.column === "idle" && family?.working === true ? "working" : top.column;
    columns[column].push({
      kind: "thread",
      key: top.key,
      thread: top.thread,
      parent: null,
      nextStep: top.nextStep,
      subs: family === undefined ? [] : [...family.subs].sort(byActivity),
      unloadedSubCount: family?.unloadedCount ?? 0,
    });
  }

  for (const [key, bucket] of buckets) {
    const parent = byKey.get(bucket.parentKey) ?? null;
    const [only] = bucket.threads;
    columns[bucket.column].push(
      bucket.threads.length === 1 && bucket.unloadedCount === 0 && only !== undefined
        ? {
            kind: "thread",
            key: keyOf(only),
            thread: only,
            parent,
            nextStep: nextStepOf(only),
            subs: [],
            unloadedSubCount: 0,
          }
        : {
            kind: "subs",
            key,
            parentKey: bucket.parentKey,
            parent,
            threads: [...bucket.threads].sort(byActivity),
            unloadedCount: bucket.unloadedCount,
            unloadedFailedCount: bucket.unloadedFailedCount,
          },
    );
  }

  for (const column of STATUS_COLUMNS) {
    columns[column].sort((left, right) => cardActivityMs(right) - cardActivityMs(left));
  }
  return columns;
}

/** Threads that need you or just finished: the count the Status button and the app badge show. */
export function statusNeedsYouCount(board: StatusBoard): number {
  return [...board.attention, ...board.done].reduce(
    (total, card) => total + statusCardCount(card),
    0,
  );
}

const NEXT_NEEDS_YOU_COLUMNS = ["attention", "done", "continue"] as const;

function needsYouThreads(board: StatusBoard): ReadonlyArray<EnvironmentThreadShell> {
  return NEXT_NEEDS_YOU_COLUMNS.flatMap((column) =>
    board[column].flatMap((card) => (card.kind === "thread" ? [card.thread] : card.threads)),
  );
}

/** Keys of the threads "next needs you" visits, from the top of the Status page down. */
export function nextNeedsYouOrder(board: StatusBoard): ReadonlyArray<string> {
  return needsYouThreads(board).map(keyOf);
}

/** One walk down the threads that wait on the user. */
export interface NeedsYouRound {
  /** The project it goes through before any other. */
  readonly projectKey: string | null;
  /** What each thread it opened was waiting with, by key: one waiting with something new is new. */
  readonly seen: ReadonlyMap<string, string>;
}

export function startNeedsYouRound(projectKey: string | null = null): NeedsYouRound {
  return { projectKey, seen: new Map() };
}

const waitingWith = (thread: EnvironmentThreadShell) =>
  `${thread.latestRun?.runId ?? ""} ${thread.pendingUserInputAt ?? ""}`;

/**
 * The first thread from the top of `nextNeedsYouOrder` that this round has not opened, never
 * `currentKey`; once it has opened them all, a new round starts from the top. Null when no other
 * thread waits.
 */
export function nextNeedsYou(
  board: StatusBoard,
  currentKey: string | null,
  round: NeedsYouRound,
): { readonly key: string | null; readonly round: NeedsYouRound } {
  const waiting = needsYouThreads(board);
  const seen = new Map<string, string>();
  for (const thread of waiting) {
    const key = keyOf(thread);
    const state = waitingWith(thread);
    if (key === currentKey || round.seen.get(key) === state) seen.set(key, state);
  }
  const isUnseen = (thread: EnvironmentThreadShell) =>
    keyOf(thread) !== currentKey && !seen.has(keyOf(thread));
  const inProject =
    round.projectKey === null
      ? undefined
      : needsYouThreads(statusBoardForProject(board, round.projectKey)).find(isUnseen);
  let next = inProject ?? waiting.find(isUnseen);
  if (next === undefined) {
    next = waiting.find((thread) => keyOf(thread) !== currentKey);
    if (next === undefined) return { key: null, round };
    seen.clear();
  }
  seen.set(keyOf(next), waitingWith(next));
  return {
    key: keyOf(next),
    round: { projectKey: inProject === undefined ? null : round.projectKey, seen },
  };
}
