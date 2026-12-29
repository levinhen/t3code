import { threadKey } from "@t3tools/client-runtime/state/entities";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import {
  sidebarParentThreadRef,
  type IdleSubagentChildren,
} from "@t3tools/client-runtime/state/threads";

import { isUserDirectedMemberThread } from "@t3tools/contracts/forkUserDirectedMembers";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { SidebarRowItemId } from "@t3tools/shared/sidebarRowLayout";

import type { SidebarThreadSummary } from "../../types";
import type { SidebarRowLayout } from "./sidebarRowLayout";

export type SidebarTreeThread = Pick<
  SidebarThreadSummary,
  | "id"
  | "environmentId"
  | "archivedAt"
  | "createdAt"
  | "modelSelection"
  | "lineage"
  | "sidebarParent"
  | "delegatedFrom"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "pendingGuestMessageCount"
  | "runtime"
  | "blockedOnThreadWait"
  | "connectionPhase"
  | "remoteWorking"
  | "memberActivity"
> & {
  readonly pendingBackgroundTasks?: SidebarThreadSummary["pendingBackgroundTasks"] | undefined;
  readonly source?:
    | Pick<
        SidebarThreadSummary["source"],
        "pendingRuntimeRequest" | "createdBy" | "creationSource" | "lineage"
      >
    | undefined;
};

export interface SidebarSubtreeSummary {
  readonly totalCount: number;
  readonly runningCount: number;
  /** Waiting on the user: an approval, an answer, or a guest's message. */
  readonly attentionCount: number;
  /** Failed, or stopped at a usage limit. */
  readonly failedCount: number;
  /** Finished, or never ran. */
  readonly doneCount: number;
}

/** What a row's fold button needs to know about the threads nested under it. */
export interface SidebarSubtreeFold {
  readonly summary: SidebarSubtreeSummary;
  /** The threads that collapsing the row hides. At zero every thread shows either way. */
  readonly foldableCount: number;
  readonly isExpanded: boolean;
}

export interface SidebarDescendantRow<T extends SidebarTreeThread> {
  readonly thread: T;
  readonly threadKey: string;
  readonly parentKey: string;
  readonly depth: number;
  readonly fold: SidebarSubtreeFold;
  /** Bit `n` is set when the line at depth `n + 1` runs on past this row to a later one. */
  readonly openLines: number;
  /** Right under the row it nests in, so its line starts at that row's title. */
  readonly startsLine: boolean;
  /** Shown under a collapsed ancestor because it is running, waiting on the user, or open. */
  readonly peek: boolean;
}

const EMPTY_SUBTREE_SUMMARY: SidebarSubtreeSummary = {
  totalCount: 0,
  runningCount: 0,
  attentionCount: 0,
  failedCount: 0,
  doneCount: 0,
};

const EMPTY_FOLD: SidebarSubtreeFold = {
  summary: EMPTY_SUBTREE_SUMMARY,
  foldableCount: 0,
  isExpanded: false,
};

const NO_IDLE_CHILDREN: ReadonlyMap<string, IdleSubagentChildren> = new Map();

const treeThreadKey = (thread: Pick<SidebarTreeThread, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

const NO_MEMBERS: ReadonlyArray<ProviderInstanceId> = [];

/** The providers the user brought into a thread by mentioning their models in its chat. */
export function sidebarMemberInstanceIds<T extends SidebarTreeThread>(
  rootKey: string,
  membersByParent: ReadonlyMap<string, readonly T[]>,
  idleChildren: ReadonlyMap<string, IdleSubagentChildren>,
): ReadonlyArray<ProviderInstanceId> {
  const loaded = membersByParent.get(rootKey) ?? [];
  const idle = idleChildren.get(rootKey)?.memberInstanceIds ?? NO_MEMBERS;
  if (loaded.length === 0) return idle;
  return [...new Set([...idle, ...loaded.map((child) => child.modelSelection.instanceId)])];
}

const MODEL_STACK_LIMIT = 3;
/** The round face around each icon of a stack. */
export const MODEL_FACE_REM = 1.5;
/** How far right each face of a stack starts from the one before it, which it partly covers. */
export const MODEL_STACK_STEP_REM = 1;

/** The providers a thread's row shows, left to right: its own, the user's others, earlier ones. */
export function sidebarModelStack<Entry>(
  thread: Pick<SidebarThreadSummary, "modelSelection" | "runtime" | "providerInstanceHistory">,
  providerEntryByInstanceId: ReadonlyMap<string, Entry>,
  memberInstanceIds: ReadonlyArray<ProviderInstanceId> = NO_MEMBERS,
): ReadonlyArray<Entry> {
  const own = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  return [...new Set([own, ...memberInstanceIds, ...thread.providerInstanceHistory.toReversed()])]
    .flatMap((instanceId) => providerEntryByInstanceId.get(instanceId) ?? [])
    .slice(0, MODEL_STACK_LIMIT);
}

/** The room a stack takes in its row. One face's slot stays when no provider is known. */
export function sidebarModelStackWidthRem(modelCount: number) {
  return MODEL_FACE_REM + Math.max(0, modelCount - 1) * MODEL_STACK_STEP_REM;
}

/** Where a thread counts in its parent's summary. */
type SidebarSubtreeState = "running" | "attention" | "failed" | "done";

function sidebarSubtreeState(thread: SidebarTreeThread): SidebarSubtreeState {
  switch (resolveThreadListStatus(thread)) {
    case "working":
    case "preparing":
      return "running";
    case "waiting":
      // Blocked on a thread of its own, so its turn is still going.
      return thread.runtime?.status === "running" ? "running" : "done";
    case "approval":
    case "input":
    case "action":
    case "request":
      return "attention";
    case "failed":
    case "limited":
      return "failed";
    case "connecting":
    case "reconnecting":
    case "offline":
    case "ready":
      return "done";
  }
}

/** The idle children the shell left out that no loaded row stands for yet. */
function unloadedIdleChildren<T extends SidebarTreeThread>(
  parentKey: string,
  children: readonly T[] | undefined,
  idleChildren: ReadonlyMap<string, IdleSubagentChildren>,
): { readonly count: number; readonly failedCount: number } {
  const entry = idleChildren.get(parentKey);
  if (entry === undefined) return { count: 0, failedCount: 0 };
  const loaded = new Set((children ?? []).map(treeThreadKey));
  const unloaded = entry.threadKeys.filter((key) => !loaded.has(key));
  return {
    count: unloaded.length,
    failedCount: unloaded.filter((key) => entry.failedThreadKeys.has(key)).length,
  };
}

function resolveSidebarTreeParentKey(
  thread: Pick<
    SidebarTreeThread,
    "id" | "environmentId" | "archivedAt" | "lineage" | "delegatedFrom" | "sidebarParent"
  >,
  delegatedUnderParent: ReadonlySet<string>,
): string | null {
  if (thread.archivedAt !== null) return null;
  const parent = sidebarParentThreadRef(thread);
  if (parent === null) return null;
  if (
    (thread.sidebarParent != null ||
      (thread.delegatedFrom != null && thread.lineage.relationshipToParent !== "subagent")) &&
    !delegatedUnderParent.has(
      threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
    ) &&
    !delegatedUnderParent.has(treeThreadKey(thread))
  )
    return null;
  return scopedThreadKey(parent);
}

function compareSidebarChildThreads<T extends Pick<SidebarTreeThread, "createdAt" | "id">>(
  left: T,
  right: T,
): number {
  const leftMs = Date.parse(left.createdAt);
  const rightMs = Date.parse(right.createdAt);
  if (Number.isFinite(leftMs) && Number.isFinite(rightMs) && leftMs !== rightMs) {
    return leftMs - rightMs;
  }
  return left.id.localeCompare(right.id);
}

export function buildSidebarThreadTree<T extends SidebarTreeThread>(
  threads: readonly T[],
  delegatedUnderParent: ReadonlySet<string>,
) {
  const memberThreadsByParent = new Map<string, T[]>();
  const childThreadsByParent = new Map<string, T[]>();
  for (const thread of threads) {
    const parentKey = resolveSidebarTreeParentKey(thread, delegatedUnderParent);
    if (parentKey === null || parentKey === treeThreadKey(thread)) continue;
    const member =
      thread.sidebarParent == null &&
      thread.source !== undefined &&
      isUserDirectedMemberThread(thread.source);
    const byParent = member ? memberThreadsByParent : childThreadsByParent;
    const list = byParent.get(parentKey);
    if (list) list.push(thread);
    else byParent.set(parentKey, [thread]);
  }
  // Only listed threads accept @model. A member's own helpers still belong in the tree.
  for (const [parentKey, members] of memberThreadsByParent) {
    for (const member of members) {
      const key = treeThreadKey(member);
      const helpers = childThreadsByParent.get(key);
      if (!helpers) continue;
      childThreadsByParent.delete(key);
      const siblings = childThreadsByParent.get(parentKey);
      if (siblings) siblings.push(...helpers);
      else childThreadsByParent.set(parentKey, helpers);
    }
  }
  for (const list of childThreadsByParent.values()) {
    if (list.length > 1) list.sort(compareSidebarChildThreads);
  }
  return { childThreadsByParent, memberThreadsByParent };
}

export function summarizeSidebarSubtree<T extends SidebarTreeThread>(
  rootKey: string,
  childrenByParent: ReadonlyMap<string, readonly T[]>,
  idleChildren: ReadonlyMap<string, IdleSubagentChildren> = NO_IDLE_CHILDREN,
): SidebarSubtreeSummary {
  const direct = childrenByParent.get(rootKey);
  const rootIdle = unloadedIdleChildren(rootKey, direct, idleChildren);
  if ((!direct || direct.length === 0) && rootIdle.count === 0) return EMPTY_SUBTREE_SUMMARY;

  let totalCount = 0;
  let runningCount = 0;
  let attentionCount = 0;
  let failedCount = 0;
  // The shell leaves out only children that cannot be live, so these are finished or failed.
  const addIdle = (idle: ReturnType<typeof unloadedIdleChildren>) => {
    totalCount += idle.count;
    failedCount += idle.failedCount;
  };
  addIdle(rootIdle);
  const visited = new Set<string>([rootKey]);
  const stack: T[] = [...(direct ?? [])];

  while (stack.length > 0) {
    const child = stack.pop()!;
    const childKey = treeThreadKey(child);
    if (visited.has(childKey)) continue;
    visited.add(childKey);
    totalCount += 1;

    const state = sidebarSubtreeState(child);
    if (state === "running") {
      runningCount += 1;
    } else if (state === "attention") {
      attentionCount += 1;
    } else if (state === "failed") {
      failedCount += 1;
    }

    const nested = childrenByParent.get(childKey);
    addIdle(unloadedIdleChildren(childKey, nested, idleChildren));
    if (nested) {
      for (const grandchild of nested) stack.push(grandchild);
    }
  }

  return {
    totalCount,
    runningCount,
    attentionCount,
    failedCount,
    doneCount: totalCount - runningCount - attentionCount - failedCount,
  };
}

/** Running children show under a collapsed parent, so only an open descendant expands it. */
function isSidebarSubtreeExpanded(
  threadKey: string,
  expandedById: Readonly<Record<string, boolean>>,
  hasActiveDescendant: boolean,
): boolean {
  return expandedById[threadKey] ?? hasActiveDescendant;
}

function collectActiveAncestors<T extends SidebarTreeThread>(
  rootKey: string,
  childrenByParent: ReadonlyMap<string, readonly T[]>,
  routeThreadKey: string | null,
): Set<string> {
  const activeAncestors = new Set<string>();
  if (routeThreadKey === null || routeThreadKey === rootKey) return activeAncestors;

  const visited = new Set<string>([rootKey]);
  const walk = (parentKey: string): boolean => {
    const children = childrenByParent.get(parentKey);
    if (!children) return false;
    for (const child of children) {
      const childKey = scopedThreadKey(scopeThreadRef(child.environmentId, child.id));
      if (visited.has(childKey)) continue;
      visited.add(childKey);
      if (childKey === routeThreadKey || walk(childKey)) {
        activeAncestors.add(parentKey);
        return true;
      }
    }
    return false;
  };
  walk(rootKey);
  return activeAncestors;
}

/**
 * The loaded descendants that show even while `rootKey` is collapsed: running, waiting on the
 * user, or open. `visited` guards against parent cycles and gains every descendant walked.
 */
function peekedDescendants<T extends SidebarTreeThread>(
  rootKey: string,
  childrenByParent: ReadonlyMap<string, readonly T[]>,
  routeThreadKey: string | null,
  visited: Set<string>,
) {
  const peeked: { thread: T; threadKey: string; parentKey: string }[] = [];
  const walk = (parentKey: string) => {
    for (const thread of childrenByParent.get(parentKey) ?? []) {
      const childKey = treeThreadKey(thread);
      if (visited.has(childKey)) continue;
      visited.add(childKey);
      const state = sidebarSubtreeState(thread);
      if (state === "running" || state === "attention" || childKey === routeThreadKey) {
        peeked.push({ thread, threadKey: childKey, parentKey });
      }
      walk(childKey);
    }
  };
  walk(rootKey);
  return peeked;
}

type UnlinedDescendantRow<T extends SidebarTreeThread> = Omit<
  SidebarDescendantRow<T>,
  "openLines" | "startsLine"
>;

function withLines<T extends SidebarTreeThread>(
  rows: ReadonlyArray<UnlinedDescendantRow<T>>,
): SidebarDescendantRow<T>[] {
  let below = 0;
  return rows
    .map((row, index) => ({ ...row, startsLine: row.depth > (rows[index - 1]?.depth ?? 0) }))
    .toReversed()
    .map((row) => {
      // A line deeper than this row belongs to threads under an earlier sibling.
      const openLines = below & ((1 << row.depth) - 1);
      below = openLines | (1 << (row.depth - 1));
      return { ...row, openLines };
    })
    .toReversed();
}

/** The round face around a nested subagent row's icon. */
export const SUB_MODEL_FACE_REM = 1.125;
const PROJECT_ICON_REM = 1;

/**
 * Horizontal center of a row's leading icon (or of a nested row's face aligned with the title when
 * no icon leads), in rem from the row's edge: the spine through nested rows runs down this axis.
 */
export function sidebarRowSpineInsetRem(input: {
  readonly variant: "card" | "slim" | "folder" | "folder-multiline" | "outline";
  readonly inTaskGroup: boolean;
  readonly layout: SidebarRowLayout;
}) {
  const { variant, layout } = input;
  const padding = 0.625;
  const hides = (id: SidebarRowItemId) => layout.hidden.some((token) => token.id === id);
  const modelLeads = !hides("agents");
  switch (variant) {
    case "folder":
    case "folder-multiline":
      if (input.inTaskGroup) {
        return padding + (modelLeads ? MODEL_FACE_REM : SUB_MODEL_FACE_REM) / 2;
      }
      return modelLeads ? 1.25 + MODEL_FACE_REM / 2 : 2.25 + SUB_MODEL_FACE_REM / 2;
    case "outline":
      return 2 + (hides("projectIcon") ? SUB_MODEL_FACE_REM : PROJECT_ICON_REM) / 2;
    case "slim":
      if (!hides("projectIcon")) return padding + PROJECT_ICON_REM / 2;
      return padding + (modelLeads ? MODEL_FACE_REM : SUB_MODEL_FACE_REM) / 2;
    case "card": {
      const titleLine = [layout.top, layout.middle, layout.bottom].find((line) =>
        line.some((token) => token.id === "title"),
      );
      const lead = titleLine?.[0]?.id;
      if (lead === "agents") return padding + MODEL_FACE_REM / 2;
      if (lead === "projectIcon") return padding + PROJECT_ICON_REM / 2;
      return padding + SUB_MODEL_FACE_REM / 2;
    }
  }
}

/**
 * `idleChildren` are the children the shell left out, counted before their rows load.
 * `familyKeys` lists the expanded parents that have them, whose thread family to read; a parent
 * stays listed once its rows load, so they stay mounted while it is open.
 */
export function collectVisibleSidebarDescendants<T extends SidebarTreeThread>(
  rootKey: string,
  childrenByParent: ReadonlyMap<string, readonly T[]>,
  idleChildren: ReadonlyMap<string, IdleSubagentChildren>,
  expandedById: Readonly<Record<string, boolean>>,
  routeThreadKey: string | null,
): {
  readonly fold: SidebarSubtreeFold;
  readonly rows: readonly SidebarDescendantRow<T>[];
  readonly familyKeys: readonly string[];
} {
  const summary = summarizeSidebarSubtree(rootKey, childrenByParent, idleChildren);
  if (summary.totalCount === 0) {
    return { fold: EMPTY_FOLD, rows: [], familyKeys: [] };
  }

  const activeAncestors = collectActiveAncestors(rootKey, childrenByParent, routeThreadKey);
  const rows: UnlinedDescendantRow<T>[] = [];
  const visited = new Set<string>([rootKey]);
  // Peeked rows sit one level under the collapsed parent and have no subtree of their own to open.
  const pushPeeked = (peeked: ReturnType<typeof peekedDescendants<T>>, depth: number) => {
    for (const row of peeked) rows.push({ ...row, depth, fold: EMPTY_FOLD, peek: true });
  };

  const isExpanded = isSidebarSubtreeExpanded(rootKey, expandedById, activeAncestors.has(rootKey));
  const rootPeeked = peekedDescendants(rootKey, childrenByParent, routeThreadKey, new Set(visited));
  const fold = { summary, foldableCount: summary.totalCount - rootPeeked.length, isExpanded };
  if (!isExpanded) {
    pushPeeked(rootPeeked, 1);
    return { fold, rows: withLines(rows), familyKeys: [] };
  }

  const hasUnloadedChildren = (key: string) => (idleChildren.get(key)?.threadKeys.length ?? 0) > 0;
  const familyKeys = hasUnloadedChildren(rootKey) ? [rootKey] : [];
  const walk = (parentKey: string, depth: number) => {
    const children = childrenByParent.get(parentKey);
    if (!children) return;
    for (const child of children) {
      const childKey = treeThreadKey(child);
      if (visited.has(childKey)) continue;
      visited.add(childKey);
      const childSummary = summarizeSidebarSubtree(childKey, childrenByParent, idleChildren);
      const childExpanded =
        childSummary.totalCount > 0 &&
        isSidebarSubtreeExpanded(childKey, expandedById, activeAncestors.has(childKey));
      const childVisited = new Set(visited);
      const childPeeked = peekedDescendants(
        childKey,
        childrenByParent,
        routeThreadKey,
        childVisited,
      );
      if (childExpanded && hasUnloadedChildren(childKey)) familyKeys.push(childKey);
      rows.push({
        thread: child,
        threadKey: childKey,
        parentKey,
        depth,
        fold:
          childSummary.totalCount === 0
            ? EMPTY_FOLD
            : {
                summary: childSummary,
                foldableCount: childSummary.totalCount - childPeeked.length,
                isExpanded: childExpanded,
              },
        peek: false,
      });
      if (childExpanded) {
        walk(childKey, depth + 1);
      } else {
        for (const key of childVisited) visited.add(key);
        pushPeeked(childPeeked, depth + 1);
      }
    }
  };
  walk(rootKey, 1);

  return { fold, rows: withLines(rows), familyKeys };
}

export function canNestSidebarThread<T extends SidebarTreeThread>(
  source: T,
  target: T,
  childrenByParent: ReadonlyMap<string, readonly T[]>,
): boolean {
  if (
    source.environmentId !== target.environmentId ||
    source.id === target.id ||
    [source, target].some(
      (thread) =>
        thread.archivedAt !== null ||
        thread.lineage.sideChat === true ||
        thread.lineage.workflowStep === true,
    )
  )
    return false;
  const sourceKey = treeThreadKey(source);
  const targetKey = treeThreadKey(target);
  if ((childrenByParent.get(targetKey) ?? []).some((child) => treeThreadKey(child) === sourceKey)) {
    return false;
  }
  const stack = [sourceKey];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const key = stack.pop()!;
    if (key === targetKey) return false;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const child of childrenByParent.get(key) ?? []) stack.push(treeThreadKey(child));
  }
  return true;
}
