import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { MenuAction } from "@react-native-menu/menu";
import { useGT } from "gt-react-native";
import { useCallback, useMemo } from "react";

import { useOpenTaskGroups } from "../../state/taskGroups";
import { joinTaskGroup, leaveTaskGroup, startTaskGroup } from "./taskGroupActions";

const SET_PREFIX = "task-group:set:";

/**
 * Puts the Task group submenu beside Pin: before the nested "More" menu on iOS, before
 * Rename where actions are flat, else last.
 */
export function withTaskGroupMenuAction(
  actions: MenuAction[],
  taskGroupActions: ReadonlyArray<MenuAction>,
): MenuAction[] {
  if (taskGroupActions.length === 0) return actions;
  const at = actions.findIndex((action) => action.id === "more" || action.id === "rename");
  return at < 0
    ? [...actions, ...taskGroupActions]
    : [...actions.slice(0, at), ...taskGroupActions, ...actions.slice(at)];
}

/** A thread row's way into and out of task groups, as the web thread menu offers. */
export function useThreadRowTaskGroupMenu(
  thread: Pick<
    EnvironmentThreadShell,
    "environmentId" | "id" | "title" | "taskGroupId" | "sidebarParent" | "lineage" | "archivedAt"
  >,
) {
  const gt = useGT();
  const groups = useOpenTaskGroups(thread.environmentId);
  // Side chats and workflow steps belong to their parent's place in the list.
  const offered =
    thread.archivedAt === null &&
    thread.lineage.sideChat !== true &&
    thread.lineage.workflowStep !== true;
  // A group that is completed no longer holds the thread in the list.
  const currentId = groups.some((group) => group.id === thread.taskGroupId)
    ? (thread.taskGroupId ?? null)
    : null;
  const actions = useMemo<ReadonlyArray<MenuAction>>(
    () =>
      offered
        ? [
            {
              id: "task-group",
              title: gt`Task group`,
              image: "rectangle.stack",
              subactions: [
                { id: "task-group:new", title: gt`New task group`, image: "plus" },
                ...groups.map((group): MenuAction => ({
                  id: `${SET_PREFIX}${group.id}`,
                  title: group.title,
                  state: group.id === currentId ? "on" : "off",
                })),
                ...(currentId === null
                  ? []
                  : [
                      {
                        id: "task-group:remove",
                        title: gt`Remove from task group`,
                        image: "xmark",
                      },
                    ]),
              ],
            },
          ]
        : [],
    [currentId, groups, gt, offered],
  );
  /** Runs a task group item; false for any other menu event. */
  const run = useCallback(
    (event: string): boolean => {
      if (event === "task-group:new") {
        void startTaskGroup(thread);
        return true;
      }
      if (event === "task-group:remove") {
        void leaveTaskGroup(thread);
        return true;
      }
      if (!event.startsWith(SET_PREFIX)) return false;
      const group = groups.find((candidate) => candidate.id === event.slice(SET_PREFIX.length));
      if (group) void joinTaskGroup(thread, group);
      return true;
    },
    [groups, thread],
  );
  return { actions, run };
}
