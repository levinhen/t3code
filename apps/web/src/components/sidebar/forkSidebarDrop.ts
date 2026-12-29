import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";

import type { useTaskGroupActions } from "../../hooks/useTaskGroupActions";
import { useDelegatedUnderParent } from "../../state/entities";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useUiStateStore } from "../../uiStateStore";
import { sidebarNestKey } from "../Sidebar.drag";
import type { SidebarRowDropHint } from "./SidebarThreadRow";
import { buildSidebarThreadTree, canNestSidebarThread } from "./subagentTree";
import { sidebarJoinKey, sidebarTaskGroupDropKey } from "./taskGroups.logic";

/** Every listed thread by key, and the threads each parent shows under it. */
export function useForkSidebarThreadMaps(
  listedThreads: readonly EnvironmentThreadShell[],
  promotingKey: string | null,
) {
  // Built here, not inline in Sidebar: the compiler then treats both maps as frozen. Inline maps
  // stretched a mutable range across Sidebar's hooks and left its list ref uncached, which cancels drags.
  const delegatedUnderParent = useDelegatedUnderParent();
  const keyOf = (thread: EnvironmentThreadShell) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const filtered =
    promotingKey === null
      ? listedThreads
      : listedThreads.filter((thread) => keyOf(thread) !== promotingKey);
  const { childThreadsByParent, memberThreadsByParent } = buildSidebarThreadTree(
    filtered,
    delegatedUnderParent,
  );
  const allThreadsByKey = new Map(listedThreads.map((thread) => [keyOf(thread), thread] as const));
  return { childThreadsByParent, memberThreadsByParent, allThreadsByKey };
}

/** What a dragged sidebar thread may drop onto besides the list: a row to nest under or group with, or a task group. */
export function useForkSidebarDrop(input: {
  readonly allThreadsByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly childThreadsByParent: ReadonlyMap<string, readonly EnvironmentThreadShell[]>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly serverConfigs: ReadonlySet<EnvironmentId>;
  /** Top-level and task group rows; only these split into nest and group halves. */
  readonly isListedRow: (threadKey: string) => boolean;
  readonly taskGroupActions: Pick<
    ReturnType<typeof useTaskGroupActions>,
    "taskGroupByKey" | "liveTaskGroupOf" | "joinTaskGroup" | "promoteForGrouping" | "startTaskGroup"
  >;
  readonly checkThreadOperations: (threads: ReadonlyArray<EnvironmentThreadShell>) => boolean;
}) {
  const { allThreadsByKey, childThreadsByParent, connectedEnvironmentIds, serverConfigs } = input;
  const { taskGroupByKey, liveTaskGroupOf, joinTaskGroup, promoteForGrouping, startTaskGroup } =
    input.taskGroupActions;
  const gt = useGT();
  const setSidebarParent = useOrchestrationCommand(threadEnvironment.setSidebarParent, {
    reportFailure: true,
  });
  const setThreadTaskGroup = useOrchestrationCommand(threadEnvironment.setTaskGroup, {
    reportFailure: true,
  });
  const setThreadSubtreeExpanded = useUiStateStore((store) => store.setThreadSubtreeExpanded);

  const canNest = (sourceKey: string, targetKey: string) => {
    const source = allThreadsByKey.get(sourceKey);
    const target = allThreadsByKey.get(targetKey);
    return (
      source !== undefined &&
      target !== undefined &&
      connectedEnvironmentIds.includes(source.environmentId) &&
      serverConfigs.has(source.environmentId) &&
      readEnvironmentScope(source.environmentId, AuthOrchestrationOperateScope) &&
      canNestSidebarThread(source, target, childThreadsByParent)
    );
  };
  const canGroupThread = (thread: EnvironmentThreadShell) =>
    connectedEnvironmentIds.includes(thread.environmentId) &&
    serverConfigs.has(thread.environmentId) &&
    readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope) &&
    thread.archivedAt === null &&
    thread.lineage.sideChat !== true &&
    thread.lineage.workflowStep !== true;
  const canJoinThreads = (sourceKey: string, targetKey: string) => {
    const source = allThreadsByKey.get(sourceKey);
    const target = allThreadsByKey.get(targetKey);
    if (
      source === undefined ||
      target === undefined ||
      !input.isListedRow(targetKey) ||
      sourceKey === targetKey ||
      source.environmentId !== target.environmentId ||
      !canGroupThread(source) ||
      !canGroupThread(target)
    )
      return false;
    const targetGroup = liveTaskGroupOf(target);
    // Within its own group a thread lands on the group block, which keeps it where it is.
    return targetGroup === null || liveTaskGroupOf(source)?.id !== targetGroup.id;
  };
  const canJoinTaskGroup = (sourceKey: string, groupKey: string) => {
    const source = allThreadsByKey.get(sourceKey);
    const group = taskGroupByKey.get(groupKey);
    return (
      source !== undefined &&
      group !== undefined &&
      group.archivedAt === null &&
      group.environmentId === source.environmentId &&
      canGroupThread(source)
    );
  };
  const resolveRowDropHint = (sourceKey: string, targetKey: string): SidebarRowDropHint => {
    const target = allThreadsByKey.get(targetKey);
    const group = target ? liveTaskGroupOf(target) : null;
    return {
      joinLabel: canJoinThreads(sourceKey, targetKey)
        ? group
          ? gt`Add to ${{ group: group.title }}`
          : gt`New task group`
        : null,
      canNest: canNest(sourceKey, targetKey),
    };
  };
  const groupThreadWith = (
    source: EnvironmentThreadShell,
    targetKey: string,
    sourceIsChild: boolean,
  ) => {
    const target = allThreadsByKey.get(targetKey);
    if (target === undefined || !input.checkThreadOperations([source, target])) return;
    const group = liveTaskGroupOf(target);
    if (group !== null) {
      void joinTaskGroup(source, group, sourceIsChild);
      return;
    }
    void (async () => {
      if (!(await promoteForGrouping(source, sourceIsChild))) return;
      await startTaskGroup(source.environmentId, [target, source]);
    })();
  };
  /** Handles a drop onto a row's halves or a task group; false when `overId` is a list position. */
  const dropOnTarget = (
    activeThread: EnvironmentThreadShell,
    activeKey: string,
    overId: string,
    isChild: boolean,
  ): boolean => {
    const joinKey = sidebarJoinKey(overId);
    if (joinKey !== null) {
      if (canJoinThreads(activeKey, joinKey)) groupThreadWith(activeThread, joinKey, isChild);
      return true;
    }
    const dropGroupKey = sidebarTaskGroupDropKey(overId);
    if (dropGroupKey !== null) {
      const group = taskGroupByKey.get(dropGroupKey);
      if (
        group &&
        canJoinTaskGroup(activeKey, dropGroupKey) &&
        input.checkThreadOperations([activeThread])
      ) {
        void joinTaskGroup(activeThread, group, isChild);
      }
      return true;
    }
    const nestKey = sidebarNestKey(overId);
    if (nestKey === null) return false;
    const parent = allThreadsByKey.get(nestKey);
    if (
      parent &&
      canNest(activeKey, nestKey) &&
      input.checkThreadOperations([activeThread, parent])
    ) {
      setThreadSubtreeExpanded(nestKey, true);
      void (async () => {
        const nested = await setSidebarParent({
          environmentId: activeThread.environmentId,
          input: {
            threadId: activeThread.id,
            parent: { kind: "thread", threadId: parent.id },
          },
        });
        // A child follows its parent's group; a membership of its own would be stale.
        const parentGroup = liveTaskGroupOf(parent)?.id ?? null;
        if (nested._tag === "Success" && (activeThread.taskGroupId ?? null) !== parentGroup) {
          void setThreadTaskGroup({
            environmentId: activeThread.environmentId,
            input: { threadId: activeThread.id, taskGroupId: parentGroup },
          });
        }
      })();
    }
    return true;
  };
  return { canNest, canJoinThreads, canJoinTaskGroup, resolveRowDropHint, dropOnTarget };
}
