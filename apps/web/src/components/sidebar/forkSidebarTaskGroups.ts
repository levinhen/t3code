import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import {
  AuthOrchestrationOperateScope,
  type ContextMenuItem,
  type ContextMenuSource,
  type ScopedProjectRef,
  type TaskGroupUpdateInput,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import {
  taskGroupExpansionKey,
  taskGroupSettledExpansionKey,
} from "../../hooks/useTaskGroupActions";
import type { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { showThreadUndoNotice } from "../../hooks/showThreadUndoNotice";
import { useStableCallback } from "../../hooks/useStableCallback";
import { readLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import type { useProjects } from "../../state/entities";
import { refreshRoom, roomEnvironment, useRoomEnvironmentIds } from "../../state/rooms";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { taskGroupEnvironment, type EnvironmentTaskGroupShell } from "../../state/taskGroups";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { TASK_GROUP_COLORS, taskGroupColorClasses } from "../../taskGroupColors";
import { useUiStateStore } from "../../uiStateStore";
import { taskGroupFolderPath } from "../room/room.logic";
import { useSidebarMobile } from "../ui/sidebar";
import { taskGroupKey } from "./taskGroups.logic";

const EMPTY_THREADS: readonly EnvironmentThreadShell[] = [];

/** The sidebar's task group handlers: new thread, rename, collapse, restore, and the group menu. */
export function useForkSidebarTaskGroups(input: {
  readonly taskGroups: ReadonlyArray<EnvironmentTaskGroupShell>;
  readonly taskGroupBlocks: ReadonlyArray<{
    readonly key: string;
    readonly openThreads: readonly EnvironmentThreadShell[];
    readonly settledThreads: readonly EnvironmentThreadShell[];
  }>;
  readonly projects: ReturnType<typeof useProjects>;
  readonly newThreadContext: ReturnType<typeof useHandleNewThread>;
}) {
  const { taskGroupBlocks, projects, newThreadContext } = input;
  const { handleNewThread } = newThreadContext;
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const setThreadSubtreeExpanded = useUiStateStore((store) => store.setThreadSubtreeExpanded);
  const updateTaskGroup = useOrchestrationCommand(taskGroupEnvironment.updateTaskGroup, {
    reportFailure: true,
  });
  const deleteTaskGroup = useOrchestrationCommand(taskGroupEnvironment.deleteTaskGroup, {
    reportFailure: true,
  });
  const undeleteTaskGroup = useOrchestrationCommand(taskGroupEnvironment.undeleteTaskGroup, {
    reportFailure: false,
  });
  const regenerateTaskGroupTitle = useOrchestrationCommand(
    taskGroupEnvironment.regenerateTaskGroupTitle,
    { reportFailure: true },
  );
  const roomEnvironmentIds = useRoomEnvironmentIds();
  const openRoom = useOrchestrationCommand(roomEnvironment.open, { reportFailure: true });
  const [renamingTaskGroupKey, setRenamingTaskGroupKey] = useState<string | null>(null);
  const [regeneratingKeys, setRegeneratingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const regenerateName = useStableCallback((group: EnvironmentTaskGroupShell) => {
    const key = taskGroupKey(group.environmentId, group.id);
    setRegeneratingKeys((keys) => new Set(keys).add(key));
    void regenerateTaskGroupTitle({
      environmentId: group.environmentId,
      input: { taskGroupId: group.id },
    }).finally(() =>
      setRegeneratingKeys((keys) => {
        const next = new Set(keys);
        next.delete(key);
        return next;
      }),
    );
  });
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const archivedTaskGroups = input.taskGroups
    .filter((group) => group.archivedAt !== null)
    .toSorted((left, right) => (right.archivedAt ?? "").localeCompare(left.archivedAt ?? ""))
    .map((group) => ({ key: taskGroupKey(group.environmentId, group.id), group }));

  const taskGroupProjectRef = (
    group: EnvironmentTaskGroupShell,
    members: readonly EnvironmentThreadShell[],
  ): ScopedProjectRef | null => {
    // A new thread in a group starts where its members last worked.
    const latest = members.toSorted((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt),
    )[0];
    if (latest !== undefined) return scopeProjectRef(latest.environmentId, latest.projectId);
    const fallback = newThreadContext.defaultProjectRef;
    if (fallback !== null && fallback.environmentId === group.environmentId) return fallback;
    const project = projects.find(
      (candidate) =>
        candidate.environmentId === group.environmentId && candidate.archivedAt == null,
    );
    return project ? scopeProjectRef(project.environmentId, project.id) : null;
  };
  const taskGroupMembers = (groupKey: string) => {
    const block = taskGroupBlocks.find((candidate) => candidate.key === groupKey);
    return block ? [...block.openThreads, ...block.settledThreads] : EMPTY_THREADS;
  };
  const startThreadInTaskGroup = useStableCallback(
    (group: EnvironmentTaskGroupShell, projectRef?: ScopedProjectRef) => {
      const target =
        projectRef ??
        taskGroupProjectRef(group, taskGroupMembers(taskGroupKey(group.environmentId, group.id)));
      if (target === null) return;
      if (isMobile) setOpenMobile(false);
      void handleNewThread(target, { taskGroupId: group.id });
    },
  );
  const toggleTaskGroup = useStableCallback((groupKey: string, collapsed: boolean) =>
    setThreadSubtreeExpanded(taskGroupExpansionKey(groupKey), collapsed),
  );
  const toggleTaskGroupSettled = useStableCallback((groupKey: string, expanded: boolean) =>
    setThreadSubtreeExpanded(taskGroupSettledExpansionKey(groupKey), !expanded),
  );
  const startTaskGroupRename = useStableCallback((groupKey: string) =>
    setRenamingTaskGroupKey(groupKey),
  );
  const cancelTaskGroupRename = useStableCallback(() => setRenamingTaskGroupKey(null));
  const commitTaskGroupRename = useStableCallback(
    (group: EnvironmentTaskGroupShell, title: string) => {
      setRenamingTaskGroupKey(null);
      const trimmed = title.trim();
      if (trimmed.length === 0 || trimmed === group.title) return;
      void updateTaskGroup({
        environmentId: group.environmentId,
        input: { taskGroupId: group.id, title: trimmed },
      });
    },
  );
  const restoreTaskGroup = useStableCallback((group: EnvironmentTaskGroupShell) => {
    void updateTaskGroup({
      environmentId: group.environmentId,
      input: { taskGroupId: group.id, archived: false },
    });
  });
  const handleTaskGroupContextMenu = useStableCallback(
    (
      group: EnvironmentTaskGroupShell,
      position: { x: number; y: number },
      source: ContextMenuSource,
    ) => {
      const api = readLocalApi();
      if (!api) return;
      void (async () => {
        const canOperate = readEnvironmentScope(group.environmentId, AuthOrchestrationOperateScope);
        const groupKey = taskGroupKey(group.environmentId, group.id);
        const sharedFolder = taskGroupFolderPath(
          appAtomRegistry.get(serverEnvironment.configValueAtom(group.environmentId)),
          group.id,
        );
        const items: ContextMenuItem<string>[] =
          group.archivedAt !== null
            ? [
                { id: "restore", label: gt`Restore task group`, icon: "refresh-cw" },
                {
                  id: "delete",
                  label: gt`Ungroup threads`,
                  icon: "trash",
                  destructive: true,
                  separatorBefore: true,
                },
              ]
            : [
                {
                  id: "new-thread",
                  label: gt`New thread in task group`,
                  icon: "message-square-plus",
                  disabled: taskGroupProjectRef(group, taskGroupMembers(groupKey)) === null,
                },
                ...(group.room != null
                  ? [{ id: "room-view", label: gt`Open room chat`, icon: "message-square" }]
                  : roomEnvironmentIds.includes(group.environmentId)
                    ? [{ id: "room-open", label: gt`Turn on room chat`, icon: "message-square" }]
                    : []),
                ...(sharedFolder === null
                  ? []
                  : [{ id: "shared-folder", label: gt`Open shared folder`, icon: "folder-tree" }]),
                {
                  id: "rename",
                  label: gt`Rename task group`,
                  icon: "pencil",
                  separatorBefore: true,
                },
                { id: "regenerate", label: gt`Regenerate name`, icon: "refresh-cw" },
                {
                  id: "color",
                  label: gt({ context: "submenu, task group colour" })`Color`,
                  children: TASK_GROUP_COLORS.map((color) => ({
                    id: `color:${color}`,
                    label: m(taskGroupColorClasses(color).label),
                    checked: group.color === color,
                  })),
                },
                group.pinnedAt !== null
                  ? { id: "unpin", label: gt`Unpin task group`, icon: "pin-off" }
                  : { id: "pin", label: gt`Pin task group`, icon: "pin" },
                {
                  id: "archive",
                  label: gt`Complete task group`,
                  detail: gt`Settles threads, deletes the folder`,
                  icon: "circle-check",
                  separatorBefore: true,
                },
                {
                  id: "delete",
                  label: gt`Ungroup threads`,
                  detail: gt`Deletes the shared folder`,
                  icon: "trash",
                  destructive: true,
                },
              ];
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            canOperate
              ? items
              : items.map((item) =>
                  item.id === "new-thread" || item.id === "room-view" || item.id === "shared-folder"
                    ? item
                    : { ...item, disabled: true },
                ),
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        const action = clicked.value;
        const update = (input: Omit<TaskGroupUpdateInput, "taskGroupId">) =>
          void updateTaskGroup({
            environmentId: group.environmentId,
            input: { taskGroupId: group.id, ...input },
          });
        if (action.startsWith("color:")) {
          const color = TASK_GROUP_COLORS.find((candidate) => `color:${candidate}` === action);
          if (color !== undefined && color !== group.color) update({ color });
          return;
        }
        const showRoom = (files?: true) =>
          void router.navigate({
            to: "/room/$environmentId/$taskGroupId",
            params: { environmentId: group.environmentId, taskGroupId: group.id },
            search: files === undefined ? {} : { files },
          });
        switch (action) {
          case "new-thread":
            startThreadInTaskGroup(group);
            return;
          case "room-view":
            showRoom();
            return;
          case "shared-folder":
            showRoom(true);
            return;
          case "room-open":
            void openRoom({ environmentId: group.environmentId, input: { roomId: group.id } }).then(
              (result) => {
                if (result._tag !== "Success") return;
                refreshRoom(group.environmentId, group.id);
                showRoom();
              },
            );
            return;
          case "rename":
            setRenamingTaskGroupKey(groupKey);
            return;
          case "regenerate":
            regenerateName(group);
            return;
          case "pin":
          case "unpin":
            update({ pinned: action === "pin" });
            return;
          case "archive":
            update({ archived: true, settleMemberThreads: true });
            return;
          case "restore":
            update({ archived: false });
            return;
          case "delete": {
            const claim = ThreadUndo.begin("ungroup", groupKey);
            void deleteTaskGroup({
              environmentId: group.environmentId,
              input: { taskGroupId: group.id },
            }).then((result) => {
              // Servers that cannot undo a delete do not report the threads it took out.
              const threadIds = result._tag === "Success" ? result.value.threadIds : undefined;
              if (threadIds === undefined) return claim.finish();
              showThreadUndoNotice({
                action: "Ungrouped",
                claim,
                undo: () =>
                  undeleteTaskGroup({
                    environmentId: group.environmentId,
                    input: { taskGroupId: group.id, threadIds },
                  }),
                failureTitle: gt`Failed to undo ungroup`,
              });
            });
            return;
          }
        }
      })();
    },
  );
  const toggleArchived = useStableCallback(() => setArchivedExpanded((expanded) => !expanded));

  return {
    archivedTaskGroups,
    archivedExpanded,
    toggleArchived,
    renamingKey: renamingTaskGroupKey,
    regeneratingKeys,
    regenerateName,
    projectRef: taskGroupProjectRef,
    startThread: startThreadInTaskGroup,
    toggle: toggleTaskGroup,
    toggleSettled: toggleTaskGroupSettled,
    startRename: startTaskGroupRename,
    cancelRename: cancelTaskGroupRename,
    commitRename: commitTaskGroupRename,
    restore: restoreTaskGroup,
    openContextMenu: handleTaskGroupContextMenu,
  };
}
