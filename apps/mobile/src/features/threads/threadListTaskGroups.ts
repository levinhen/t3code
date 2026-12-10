import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  partitionTaskGroupMembers,
  type EnvironmentTaskGroupShell,
} from "@t3tools/client-runtime/state/task-groups";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import {
  isShownUnderParent,
  sidebarChildrenWithListedParents,
} from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ProjectId, TaskGroupColor } from "@t3tools/contracts";
import { foldSearchQuery } from "@t3tools/shared/paletteSearch";

import {
  buildThreadListV2ListItems,
  resolveThreadListV2RowStatus,
  resolveThreadListV2WokeAt,
  type ThreadListV2Item,
  type ThreadListV2ListItem,
} from "./threadListV2";
import type {
  ThreadListCompletedTaskGroupsItem,
  ThreadListTaskGroupDot,
  ThreadListTaskGroupHeaderItem,
  ThreadListTaskGroupSettledItem,
} from "./threadListTaskGroupItems";

/** Which groups the user closed, and which opened their settled fold. */
export interface ThreadListTaskGroupUi {
  readonly collapsedKeys: ReadonlySet<string>;
  readonly settledExpandedKeys: ReadonlySet<string>;
}

interface TaskGroupBlockLayout {
  readonly header: ThreadListTaskGroupHeaderItem;
  readonly members: ReadonlyArray<ThreadListV2Item>;
  readonly settledFold: ThreadListTaskGroupSettledItem | null;
  readonly settledMembers: ReadonlyArray<ThreadListV2Item>;
}

export interface ThreadListTaskGroupLayout {
  /** The threads the ordinary shelves arrange: all but the members shown in a group. */
  readonly rest: ReadonlyArray<EnvironmentThreadShell>;
  readonly blocks: ReadonlyArray<TaskGroupBlockLayout>;
  readonly completed: ReadonlyArray<EnvironmentTaskGroupShell>;
}

const threadKey = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  `${thread.environmentId}:${thread.id}`;

function hiddenMembersDot(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ThreadListTaskGroupDot | null {
  let dot: ThreadListTaskGroupDot | null = null;
  for (const thread of threads) {
    const status = resolveThreadListV2RowStatus(thread);
    if (status === "approval" || status === "input" || status === "request") return "attention";
    if (status === "failed") dot = "failed";
    else if (status === "working" && dot === null) dot = "working";
  }
  return dot;
}

/**
 * Pulls each open task group's members out of the list into a block, like the web sidebar.
 * Snoozed members wait in the Snoozed shelf, and a search lists every match loose.
 */
export function layoutThreadListTaskGroups(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly groups: ReadonlyArray<EnvironmentTaskGroupShell>;
  readonly environmentId: EnvironmentId | null;
  readonly projectRefs?: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }> | null;
  readonly searchQuery: string;
  readonly now: string;
  readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly queuedThreadKeys?: ReadonlySet<string>;
  readonly selectedThreadKey: string | null;
  readonly ui: ThreadListTaskGroupUi;
}): ThreadListTaskGroupLayout {
  const groups =
    input.environmentId === null
      ? input.groups
      : input.groups.filter((group) => group.environmentId === input.environmentId);
  if (groups.length === 0 || foldSearchQuery(input.searchQuery).length > 0) {
    return { rest: input.threads, blocks: [], completed: [] };
  }
  const completed = groups
    .filter((group) => group.archivedAt !== null)
    .sort((left, right) => (right.archivedAt ?? "").localeCompare(left.archivedAt ?? ""));
  if (completed.length === groups.length) return { rest: input.threads, blocks: [], completed };

  const projectKeys = input.projectRefs
    ? new Set(input.projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`))
    : null;
  const underParent = sidebarChildrenWithListedParents(input.threads);
  // The rows the list would show; a member it would hide stays hidden.
  const listed = input.threads.filter(
    (thread) =>
      thread.archivedAt === null &&
      thread.taskGroupId != null &&
      !isShownUnderParent(
        { environmentId: thread.environmentId, threadId: thread.id },
        thread.lineage,
        underParent,
        thread.sidebarParent,
      ) &&
      (input.environmentId === null || thread.environmentId === input.environmentId) &&
      (projectKeys === null || projectKeys.has(`${thread.environmentId}:${thread.projectId}`)),
  );
  const partition = partitionTaskGroupMembers({
    threads: listed,
    groups,
    isSnoozed: (thread) =>
      (input.snoozeEnvironmentIds?.has(thread.environmentId) ?? true) &&
      effectiveSnoozed(thread, { now: input.now }),
    isSettled: (thread) =>
      (input.settlementEnvironmentIds?.has(thread.environmentId) ?? true) &&
      thread.settledOverride === "settled" &&
      input.queuedThreadKeys?.has(threadKey(thread)) !== true,
    keepEmptyGroups: projectKeys === null,
  });
  const rest =
    partition.memberKeys.size === 0
      ? input.threads
      : input.threads.filter((thread) => !partition.memberKeys.has(threadKey(thread)));
  const selectedOnly = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
    input.selectedThreadKey === null
      ? []
      : threads.filter((thread) => threadKey(thread) === input.selectedThreadKey);
  const blocks = partition.blocks.map((block): TaskGroupBlockLayout => {
    const collapsed = input.ui.collapsedKeys.has(block.key);
    const settledExpanded = input.ui.settledExpandedKeys.has(block.key);
    // A closed group still shows the open thread, as the web sidebar does.
    const openThreads = collapsed ? selectedOnly(block.openThreads) : block.openThreads;
    const settledThreads =
      collapsed || !settledExpanded ? selectedOnly(block.settledThreads) : block.settledThreads;
    const hidden = collapsed
      ? [...block.openThreads, ...block.settledThreads].filter(
          (thread) => threadKey(thread) !== input.selectedThreadKey,
        )
      : [];
    return {
      header: {
        type: "v2-task-group",
        key: `v2-task-group:${block.key}`,
        groupKey: block.key,
        group: block.group,
        collapsed,
        memberCount: block.openThreads.length + block.settledThreads.length,
        dot: hidden.length === 0 ? null : hiddenMembersDot(hidden),
      },
      members: openThreads.map((thread) => ({
        thread,
        variant: "card",
        snoozed: false,
        pinned: false,
        wokeAt: resolveThreadListV2WokeAt(thread, { now: input.now }),
        isLast: false,
      })),
      settledFold:
        collapsed || block.settledThreads.length === 0
          ? null
          : {
              type: "v2-task-group-settled",
              key: `v2-task-group-settled:${block.key}`,
              groupKey: block.key,
              color: block.group.color,
              count: block.settledThreads.length,
              expanded: settledExpanded,
            },
      settledMembers: settledThreads.map((thread) => ({
        thread,
        variant: "slim",
        snoozed: false,
        pinned: false,
        wokeAt: null,
        isLast: false,
      })),
    };
  });
  return { rest, blocks, completed };
}

/**
 * Places the group blocks after the pinned rows, where the web sidebar puts them, and the
 * completed groups at the end. Returns `items` itself when there is nothing to place.
 */
export function insertThreadListTaskGroupItems(
  items: ThreadListV2ListItem[],
  layout: ThreadListTaskGroupLayout,
  rowOptions: Omit<Parameters<typeof buildThreadListV2ListItems>[0], "items" | "pendingTasks">,
): ThreadListV2ListItem[] {
  if (layout.blocks.length === 0 && layout.completed.length === 0) return items;
  const memberRows = (members: ReadonlyArray<ThreadListV2Item>, color: TaskGroupColor) =>
    members.length === 0
      ? []
      : buildThreadListV2ListItems({ ...rowOptions, items: members, pendingTasks: [] }).map((row) =>
          row.type === "v2-thread" ? { ...row, taskGroupRail: color } : row,
        );
  const groupItems = layout.blocks.flatMap((block): ThreadListV2ListItem[] => [
    block.header,
    ...memberRows(block.members, block.header.group.color),
    ...(block.settledFold === null ? [] : [block.settledFold]),
    ...memberRows(block.settledMembers, block.header.group.color),
  ]);
  let at = 0;
  while (at < items.length) {
    const item = items[at]!;
    if (item.type !== "v2-pending" && !(item.type === "v2-thread" && item.item.pinned)) break;
    at += 1;
  }
  const before = items.slice(0, at);
  const last = before.at(-1);
  if (
    groupItems.length > 0 &&
    last !== undefined &&
    (last.type === "v2-thread" || last.type === "v2-pending") &&
    last.showTrailingDivider
  ) {
    before[before.length - 1] = { ...last, showTrailingDivider: false };
  }
  const completedItem: ThreadListCompletedTaskGroupsItem[] =
    layout.completed.length === 0
      ? []
      : [
          {
            type: "v2-task-groups-completed",
            key: "v2-task-groups-completed",
            groups: layout.completed,
          },
        ];
  return [...before, ...groupItems, ...items.slice(at), ...completedItem];
}
