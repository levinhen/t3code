import type { EnvironmentTaskGroupShell } from "@t3tools/client-runtime/state/task-groups";
import type { TaskGroupColor } from "@t3tools/contracts/orchestrationTaskGroup";

/** What a collapsed group's header shows for the members it hides. */
export type ThreadListTaskGroupDot = "attention" | "failed" | "working";

export interface ThreadListTaskGroupHeaderItem {
  readonly type: "v2-task-group";
  readonly key: string;
  readonly groupKey: string;
  readonly group: EnvironmentTaskGroupShell;
  readonly collapsed: boolean;
  readonly memberCount: number;
  readonly dot: ThreadListTaskGroupDot | null;
  /** The group waits whole in the Snoozed shelf. */
  readonly snoozed: boolean;
}

/** The fold that holds a group's settled members, at the bottom of the group. */
export interface ThreadListTaskGroupSettledItem {
  readonly type: "v2-task-group-settled";
  readonly key: string;
  readonly groupKey: string;
  readonly color: TaskGroupColor;
  readonly count: number;
  readonly expanded: boolean;
}

/** Completed groups, each of which can come back or be dissolved. */
export interface ThreadListCompletedTaskGroupsItem {
  readonly type: "v2-task-groups-completed";
  readonly key: "v2-task-groups-completed";
  readonly groups: ReadonlyArray<EnvironmentTaskGroupShell>;
}

export type ThreadListTaskGroupListItem =
  | ThreadListTaskGroupHeaderItem
  | ThreadListTaskGroupSettledItem
  | ThreadListCompletedTaskGroupsItem;

export function isThreadListTaskGroupListItem(value: {
  readonly type: string;
}): value is ThreadListTaskGroupListItem {
  return (
    value.type === "v2-task-group" ||
    value.type === "v2-task-group-settled" ||
    value.type === "v2-task-groups-completed"
  );
}

export function threadListTaskGroupItemsAreEqual(
  previous: { readonly type: string },
  item: ThreadListTaskGroupListItem,
): boolean {
  if (previous.type !== item.type || !isThreadListTaskGroupListItem(previous)) return false;
  switch (item.type) {
    case "v2-task-group":
      return (
        previous.type === "v2-task-group" &&
        previous.key === item.key &&
        previous.group === item.group &&
        previous.collapsed === item.collapsed &&
        previous.memberCount === item.memberCount &&
        previous.dot === item.dot &&
        previous.snoozed === item.snoozed
      );
    case "v2-task-group-settled":
      return (
        previous.type === "v2-task-group-settled" &&
        previous.key === item.key &&
        previous.color === item.color &&
        previous.count === item.count &&
        previous.expanded === item.expanded
      );
    case "v2-task-groups-completed":
      return (
        previous.type === "v2-task-groups-completed" &&
        previous.groups.length === item.groups.length &&
        previous.groups.every((group, index) => group === item.groups[index])
      );
  }
}
