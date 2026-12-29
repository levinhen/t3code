import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { TaskGroupBlock } from "@t3tools/client-runtime/state/task-groups";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";

import { readEnvironmentScope } from "../../state/session";
import type { EnvironmentTaskGroupShell } from "../../state/taskGroups";
import type { SidebarSection } from "../Sidebar.logic";
import type { useForkSidebarTaskGroups } from "./forkSidebarTaskGroups";
import {
  SidebarTaskGroupBlock,
  SidebarTaskGroupFolderHeader,
  SidebarTaskGroupRegion,
} from "./SidebarTaskGroupBlock";
import {
  groupTaskGroupThreadsByFolder,
  sidebarTaskGroupRowId,
  taskGroupSharesProject,
} from "./taskGroups.logic";

type SidebarTaskGroupBlockView = TaskGroupBlock<
  EnvironmentTaskGroupShell,
  EnvironmentThreadShell
> & {
  readonly collapsed: boolean;
  readonly settledExpanded: boolean;
  readonly visibleOpenThreads: readonly EnvironmentThreadShell[];
  readonly visibleSettledThreads: readonly EnvironmentThreadShell[];
  readonly hiddenThreads: readonly EnvironmentThreadShell[];
};

/**
 * The sidebar's task group blocks, at the top of Active or, for groups snoozed whole, of Snoozed.
 * Member rows come from the sidebar's own row renderer.
 */
export function forkSidebarTaskGroupRegion(input: {
  readonly section: "active" | "snoozed";
  readonly blocks: ReadonlyArray<SidebarTaskGroupBlockView>;
  readonly appendThreadRows: (
    target: ReactNode[],
    thread: EnvironmentThreadShell,
    section: SidebarSection,
    folderRow?: string,
    groupRow?: string,
    oneLine?: boolean,
  ) => void;
  readonly groupByFolder: boolean;
  readonly projectGroups: ReadonlyArray<{
    readonly projectKey: string;
    readonly memberProjects: ReadonlyArray<{ readonly environmentId: string; readonly id: string }>;
  }>;
  readonly projectLabel: (projectKey: `${EnvironmentId}:${ProjectId}`) => string;
  /** The group the dragged thread is over, unless the drag only carries context. */
  readonly dropTarget: { readonly groupKey: string; readonly activeKey: string } | null;
  /** Whether a group can take the dragged thread; null while none is dragged. */
  readonly canDropOn: ((groupKey: string) => boolean) | null;
  readonly ui: ReturnType<typeof useForkSidebarTaskGroups>;
  readonly onContextMenu: ReturnType<typeof useForkSidebarTaskGroups>["openContextMenu"];
}): ReactNode {
  const { section, blocks, appendThreadRows, dropTarget, ui } = input;
  const marker = section === "snoozed" ? "snoozed-task-groups" : "task-groups";
  const projectGroupKeyByProjectKey = new Map(
    input.projectGroups.flatMap((group) =>
      group.memberProjects.map(
        (project) => [`${project.environmentId}:${project.id}`, group.projectKey] as const,
      ),
    ),
  );
  return (
    <SidebarTaskGroupRegion
      key={marker}
      marker={marker}
      toggleKey={blocks.map(taskGroupToggleKey).join("\n")}
      dragging={input.canDropOn !== null}
    >
      {blocks.map((block) => {
        const rowId = sidebarTaskGroupRowId(block.key);
        const groupOperable = readEnvironmentScope(
          block.group.environmentId,
          AuthOrchestrationOperateScope,
        );
        const memberRows: ReactNode[] = [];
        const settledRows: ReactNode[] = [];
        const sharesProject = taskGroupSharesProject(block);
        if (block.collapsed) {
          for (const thread of [...block.visibleOpenThreads, ...block.visibleSettledThreads]) {
            appendThreadRows(
              memberRows,
              thread,
              thread.settledOverride === "settled" ? "settled" : section,
              undefined,
              rowId,
              sharesProject,
            );
          }
        } else {
          // Folders follow the sidebar's project groups, so a repo's
          // projects share one folder as they share one name.
          const folders =
            input.groupByFolder && !sharesProject
              ? groupTaskGroupThreadsByFolder(
                  block.visibleOpenThreads,
                  (thread) =>
                    projectGroupKeyByProjectKey.get(
                      `${thread.environmentId}:${thread.projectId}`,
                    ) ?? `${thread.environmentId}:${thread.projectId}`,
                )
              : [{ folderKey: null, threads: block.visibleOpenThreads }];
          for (const folder of folders) {
            const first = folder.threads[0];
            if (folder.folderKey !== null && first !== undefined) {
              memberRows.push(
                <SidebarTaskGroupFolderHeader
                  key={`task-folder:${block.key}:${folder.folderKey}`}
                  label={input.projectLabel(`${first.environmentId}:${first.projectId}`)}
                  count={folder.threads.length}
                  navigationParent={rowId}
                  onNewThread={
                    groupOperable
                      ? () =>
                          ui.startThread(
                            block.group,
                            scopeProjectRef(first.environmentId, first.projectId),
                          )
                      : null
                  }
                />,
              );
            }
            for (const thread of folder.threads) {
              appendThreadRows(memberRows, thread, section, undefined, rowId, sharesProject);
            }
          }
          for (const thread of block.visibleSettledThreads) {
            appendThreadRows(settledRows, thread, "settled", undefined, rowId, sharesProject);
          }
        }
        return (
          <SidebarTaskGroupBlock
            key={block.key}
            groupKey={block.key}
            group={block.group}
            collapsed={block.collapsed}
            memberCount={block.openThreads.length + block.settledThreads.length}
            snoozedUntil={section === "snoozed" ? sharedSnoozedUntil(block.openThreads) : null}
            hiddenThreads={block.hiddenThreads}
            canOperate={groupOperable}
            canStartThread={
              ui.projectRef(block.group, [...block.openThreads, ...block.settledThreads]) !== null
            }
            isDropTarget={
              dropTarget?.groupKey === block.key &&
              !block.openThreads
                .concat(block.settledThreads)
                .some(
                  (thread) =>
                    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) ===
                    dropTarget.activeKey,
                )
            }
            acceptsDrag={input.canDropOn?.(block.key) === true}
            isRenaming={ui.renamingKey === block.key}
            isRegenerating={ui.regeneratingKeys.has(block.key)}
            settledCount={block.settledThreads.length}
            settledExpanded={block.settledExpanded}
            memberRows={memberRows}
            settledRows={settledRows}
            onToggle={ui.toggle}
            onToggleSettled={ui.toggleSettled}
            onNewThread={ui.startThread}
            onStartRename={ui.startRename}
            onCommitRename={ui.commitRename}
            onCancelRename={ui.cancelRename}
            onRegenerateName={ui.regenerateName}
            onContextMenu={input.onContextMenu}
          />
        );
      })}
    </SidebarTaskGroupRegion>
  );
}

/** Changes when a group or its Settled fold opens or closes. */
export const taskGroupToggleKey = (block: {
  readonly key: string;
  readonly collapsed: boolean;
  readonly settledExpanded: boolean;
}) => `${block.key}:${block.collapsed}:${block.settledExpanded}`;

/** The wake time every member shares, or null when they wake apart. */
export function sharedSnoozedUntil(threads: readonly EnvironmentThreadShell[]): string | null {
  const first = threads[0]?.snoozedUntil ?? null;
  return first !== null && threads.every((thread) => thread.snoozedUntil === first) ? first : null;
}
