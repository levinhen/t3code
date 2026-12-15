import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  effectiveSnoozed,
  hasUnseenRunFailure,
} from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import {
  movedThreadCopyKeys,
  type IdleSubagentChildren,
} from "@t3tools/client-runtime/state/threads";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

import { isLatestRunSettled } from "../../session-logic";
import type { SidebarThreadSummary } from "../../types";
import { hasUnseenCompletion, resolveSidebarThreadStatus } from "../Sidebar.logic";
import { buildSidebarChildThreadsByParent } from "../sidebar/subagentTree";

export type StatusColumn = "attention" | "working" | "done" | "idle";

export const STATUS_COLUMNS: ReadonlyArray<StatusColumn> = ["attention", "working", "done", "idle"];

export interface StatusThreadCard {
  readonly kind: "thread";
  readonly key: string;
  readonly thread: SidebarThreadSummary;
  /** The thread it is nested under, for a sub that is alone in its column. */
  readonly parent: SidebarThreadSummary | null;
}

/** A parent's subs that share a column. */
export interface StatusSubGroupCard {
  readonly kind: "subs";
  readonly key: string;
  readonly parentKey: string;
  readonly parent: SidebarThreadSummary | null;
  readonly threads: ReadonlyArray<SidebarThreadSummary>;
  /** Finished subs the shell left out: counted here, listed once the parent's family loads. */
  readonly unloadedCount: number;
  readonly unloadedFailedCount: number;
}

export type StatusCard = StatusThreadCard | StatusSubGroupCard;

export type StatusBoard = Readonly<Record<StatusColumn, ReadonlyArray<StatusCard>>>;

export function statusCardCount(card: StatusCard): number {
  return card.kind === "thread" ? 1 : card.threads.length + card.unloadedCount;
}

const keyOf = (thread: Pick<SidebarThreadSummary, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** The column a thread sits in, read in the order its sidebar status pill reads. */
export function resolveStatusColumn(thread: SidebarThreadSummary): StatusColumn {
  switch (resolveSidebarThreadStatus(thread)) {
    case "approval":
    case "input":
    case "request":
      return "attention";
    case "preparing":
    case "working":
      return "working";
    case "waiting":
      // Blocked on a thread of its own, so its turn is still going.
      if (thread.runtime?.status === "running") return "working";
      break;
    case "connecting":
    case "reconnecting":
    case "offline":
      return "idle";
    case "failed":
    case "limited":
    case "ready":
      break;
  }
  if (hasUnseenRunFailure(thread)) return "attention";
  if (backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks)) return "working";
  if (
    thread.interactionMode === "plan" &&
    thread.hasActionableProposedPlan &&
    isLatestRunSettled(thread.latestRun, thread.runtime)
  ) {
    return "attention";
  }
  if (hasUnseenCompletion(thread)) return "done";
  return "idle";
}

function activityMs(thread: SidebarThreadSummary | null): number {
  const timestamp = thread === null ? null : resolveThreadActivityTimestamp(thread);
  const parsed = timestamp === null ? Number.NaN : Date.parse(timestamp);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

function cardActivityMs(card: StatusCard): number {
  if (card.kind === "thread") return activityMs(card.thread);
  return card.threads.length === 0
    ? activityMs(card.parent)
    : Math.max(...card.threads.map(activityMs));
}

/**
 * Every thread whose family is not settled, snoozed, archived or hidden, by column. Subs (threads
 * the sidebar nests under another) that share a parent and a column become one card; a thread
 * waiting on the user always shows, so a parked parent cannot hide its sub's question.
 */
export function buildStatusBoard(input: {
  readonly threads: ReadonlyArray<SidebarThreadSummary>;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly idleSubagents: ReadonlyMap<string, IdleSubagentChildren>;
  readonly hiddenThreadKeys: ReadonlySet<string>;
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
  for (const [parentKey, children] of buildSidebarChildThreadsByParent(
    live,
    input.delegatedUnderParent,
  )) {
    for (const child of children) parentOf.set(keyOf(child), parentKey);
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
  // sidebar still lists it under its open parent.
  const unparked = (key: string) => {
    const top = byKey.get(ancestorsOf(key).at(-1) ?? key);
    return (
      top === undefined ||
      (top.settledOverride !== "settled" && !effectiveSnoozed(top, { now: input.now }))
    );
  };

  const hidden = (thread: SidebarThreadSummary) =>
    input.hiddenThreadKeys.has(
      threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
    );
  const listed = live.filter(
    (thread) =>
      thread.lineage.sideChat !== true && thread.lineage.workflowStep !== true && !hidden(thread),
  );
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
    idle: [],
  };
  const buckets = new Map<
    string,
    {
      column: StatusColumn;
      parentKey: string;
      threads: SidebarThreadSummary[];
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

  for (const listedThread of listed) {
    const key = keyOf(listedThread);
    const thread = representedRequests.has(key)
      ? { ...listedThread, pendingSubagentRequest: null }
      : listedThread;
    const column = resolveStatusColumn(thread);
    if (column !== "attention" && !unparked(key)) continue;
    const parentKey = parentOf.get(key);
    if (parentKey === undefined) {
      columns[column].push({ kind: "thread", key, thread, parent: null });
    } else {
      bucketFor(column, parentKey).threads.push(thread);
    }
  }

  for (const [parentKey, idle] of input.idleSubagents) {
    const parent = byKey.get(parentKey);
    if (parent === undefined || hidden(parent) || !unparked(parentKey)) continue;
    const unloaded = idle.threadKeys.filter((key) => !byKey.has(key));
    if (unloaded.length === 0) continue;
    const bucket = bucketFor("idle", parentKey);
    bucket.unloadedCount += unloaded.length;
    bucket.unloadedFailedCount += unloaded.filter((key) => idle.failedThreadKeys.has(key)).length;
  }

  for (const [key, bucket] of buckets) {
    const parent = byKey.get(bucket.parentKey) ?? null;
    const [only] = bucket.threads;
    columns[bucket.column].push(
      bucket.threads.length === 1 && bucket.unloadedCount === 0 && only !== undefined
        ? { kind: "thread", key: keyOf(only), thread: only, parent }
        : {
            kind: "subs",
            key,
            parentKey: bucket.parentKey,
            parent,
            threads: bucket.threads.toSorted((left, right) => activityMs(right) - activityMs(left)),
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
