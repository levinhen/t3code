import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  partitionTaskGroupMembers,
  taskGroupSharesProject,
  type EnvironmentTaskGroupShell,
} from "@t3tools/client-runtime/state/task-groups";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import {
  isShownUnderParent,
  sidebarChildrenWithListedParents,
} from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { foldSearchQuery } from "@t3tools/shared/paletteSearch";

import {
  buildThreadListRowItems,
  resolveThreadListRowStatus,
  resolveThreadListWokeAt,
  type ThreadListItem,
  type ThreadListRowItem,
} from "./threadList";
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
  readonly members: ReadonlyArray<ThreadListItem>;
  readonly settledFold: ThreadListTaskGroupSettledItem | null;
  readonly settledMembers: ReadonlyArray<ThreadListItem>;
  /** Every member works in one project, so the rows leave it out and take one line. */
  readonly sharesProject: boolean;
}

export interface ThreadListTaskGroupLayout {
  /** The threads the ordinary shelves arrange: all but the members shown in a group. */
  readonly rest: ReadonlyArray<EnvironmentThreadShell>;
  readonly blocks: ReadonlyArray<TaskGroupBlockLayout>;
  /** Groups snoozed whole, as the Snoozed shelf shows them. */
  readonly snoozedBlocks: ReadonlyArray<TaskGroupBlockLayout>;
  /** The snoozed members of those groups, shown or not, for the shelf's count. */
  readonly snoozedMemberCount: number;
  readonly completed: ReadonlyArray<EnvironmentTaskGroupShell>;
}

const NO_BLOCKS: ReadonlyArray<TaskGroupBlockLayout> = [];

const threadKey = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  `${thread.environmentId}:${thread.id}`;

function hiddenMembersDot(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ThreadListTaskGroupDot | null {
  let dot: ThreadListTaskGroupDot | null = null;
  for (const thread of threads) {
    const status = resolveThreadListRowStatus(thread);
    if (status === "approval" || status === "input" || status === "request") return "attention";
    if (status === "failed") dot = "failed";
    else if (status === "working" && dot === null) dot = "working";
  }
  return dot;
}

/**
 * Pulls each open task group's members out of the list into a block, like the web sidebar.
 * Snoozed members wait in the Snoozed shelf, a group snoozed whole as a block there, and a
 * search lists every match loose.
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
  readonly queuedThreadKeys?: ReadonlySet<string>;
  readonly selectedThreadKey: string | null;
  readonly snoozedShelfExpanded: boolean;
  readonly ui: ThreadListTaskGroupUi;
}): ThreadListTaskGroupLayout {
  const loose = (
    completed: ReadonlyArray<EnvironmentTaskGroupShell>,
  ): ThreadListTaskGroupLayout => ({
    rest: input.threads,
    blocks: NO_BLOCKS,
    snoozedBlocks: NO_BLOCKS,
    snoozedMemberCount: 0,
    completed,
  });
  const groups =
    input.environmentId === null
      ? input.groups
      : input.groups.filter((group) => group.environmentId === input.environmentId);
  if (groups.length === 0 || foldSearchQuery(input.searchQuery).length > 0) return loose([]);
  const completed = groups
    .filter((group) => group.archivedAt !== null)
    .sort((left, right) => (right.archivedAt ?? "").localeCompare(left.archivedAt ?? ""));
  if (completed.length === groups.length) return loose(completed);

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
    isSnoozed: (thread) => effectiveSnoozed(thread, { now: input.now }),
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
  const blockLayout = (
    block: (typeof partition.blocks)[number],
    snoozed: boolean,
    closedShelf = false,
  ): TaskGroupBlockLayout => {
    const collapsed = closedShelf || input.ui.collapsedKeys.has(block.key);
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
        snoozed,
      },
      members: openThreads.map((thread) => ({
        thread,
        variant: snoozed ? "slim" : "card",
        snoozed,
        pinned: false,
        wokeAt: snoozed ? null : resolveThreadListWokeAt(thread, { now: input.now }),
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
      sharesProject: taskGroupSharesProject(block),
    };
  };
  const blocks = partition.blocks.map((block) => blockLayout(block, false));
  // A closed shelf still shows the open thread, inside its closed group.
  const snoozedBlocks = partition.snoozedBlocks.flatMap((block) =>
    input.snoozedShelfExpanded
      ? [blockLayout(block, true)]
      : selectedOnly([...block.openThreads, ...block.settledThreads]).length > 0
        ? [blockLayout(block, true, true)]
        : [],
  );
  const snoozedMemberCount = partition.snoozedBlocks.reduce(
    (count, block) => count + block.openThreads.length,
    0,
  );
  return { rest, blocks, snoozedBlocks, snoozedMemberCount, completed };
}

/**
 * Places the group blocks after the pinned rows, where the web sidebar puts them, and the
 * completed groups at the end. Returns `items` itself when there is nothing to place.
 */
export function insertThreadListTaskGroupItems(
  items: ThreadListRowItem[],
  layout: ThreadListTaskGroupLayout,
  rowOptions: Omit<Parameters<typeof buildThreadListRowItems>[0], "items" | "pendingTasks">,
  shelf: { readonly snoozedShelfExpanded: boolean; readonly shelfDisabled: boolean },
): ThreadListRowItem[] {
  if (
    layout.blocks.length === 0 &&
    layout.completed.length === 0 &&
    layout.snoozedMemberCount === 0
  ) {
    return items;
  }
  const memberRows = (members: ReadonlyArray<ThreadListItem>, block: TaskGroupBlockLayout) =>
    members.length === 0
      ? []
      : buildThreadListRowItems({ ...rowOptions, items: members, pendingTasks: [] }).map((row) =>
          row.type === "list-thread"
            ? {
                ...row,
                taskGroupRail: block.header.group.color,
                taskGroupOneLine: block.sharesProject,
              }
            : row,
        );
  const blockItems = (block: TaskGroupBlockLayout): ThreadListRowItem[] => [
    block.header,
    ...memberRows(block.members, block),
    ...(block.settledFold === null ? [] : [block.settledFold]),
    ...memberRows(block.settledMembers, block),
  ];
  const groupItems = layout.blocks.flatMap(blockItems);
  let at = 0;
  while (at < items.length) {
    const item = items[at]!;
    if (item.type !== "list-pending" && !(item.type === "list-thread" && item.item.pinned)) break;
    at += 1;
  }
  const before = items.slice(0, at);
  const last = before.at(-1);
  if (
    groupItems.length > 0 &&
    last !== undefined &&
    (last.type === "list-thread" || last.type === "list-pending") &&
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
  const listed = [...before, ...groupItems, ...items.slice(at)];
  if (layout.snoozedMemberCount > 0) {
    const shelfAt = listed.findIndex((item) => item.type === "list-snoozed-shelf");
    const existing = listed[shelfAt];
    // With no loose snoozed rows, the shelf goes where it would be: above Settled.
    const at =
      shelfAt !== -1
        ? shelfAt
        : listed.findIndex((item) => item.type === "list-settled-shelf") === -1
          ? listed.length
          : listed.findIndex((item) => item.type === "list-settled-shelf");
    const header: ThreadListRowItem = {
      type: "list-snoozed-shelf",
      key: "list-snoozed-shelf",
      count:
        (existing?.type === "list-snoozed-shelf" ? existing.count : 0) + layout.snoozedMemberCount,
      expanded: shelf.snoozedShelfExpanded,
      disabled: shelf.shelfDisabled,
    };
    listed.splice(at, shelfAt === -1 ? 0 : 1, header, ...layout.snoozedBlocks.flatMap(blockItems));
  }
  return [...listed, ...completedItem];
}
