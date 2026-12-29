import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { useRouter } from "@tanstack/react-router";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useRightPanelStore } from "~/rightPanelStore";
import { readProjects, readThreadShell, readThreadShells } from "~/state/entities";
import type { EnvironmentTaskGroupShell } from "~/state/taskGroups";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "~/threadRoutes";

/** The thread on screen, when the group's board is its own. */
function shownMember(
  params: Parameters<typeof resolveThreadRouteTarget>[0],
  group: EnvironmentTaskGroupShell,
): ScopedThreadRef | null {
  const target = resolveThreadRouteTarget(params);
  if (target === null) return null;
  if (target.kind === "draft") {
    const draft = useComposerDraftStore.getState().getDraftSession(target.draftId);
    return draft?.environmentId === group.environmentId && draft.taskGroupId === group.id
      ? scopeThreadRef(draft.environmentId, draft.threadId)
      : null;
  }
  const { threadRef } = target;
  const thread = readThreadShell(threadRef);
  if (thread === null || threadRef.environmentId !== group.environmentId) return null;
  const root = isListedThreadLineage(thread.lineage)
    ? thread
    : readThreadShell(scopeThreadRef(threadRef.environmentId, thread.lineage.rootThreadId));
  return thread.taskGroupId === group.id || root?.taskGroupId === group.id ? threadRef : null;
}

/**
 * Shows a task group's notice board. The board opens beside a thread, so it takes the one on
 * screen if it is in the group, else the group's latest one, else a new thread in the group, in
 * `defaultProject` when the group's environment has it.
 */
export function useOpenNoticeBoard() {
  const router = useRouter();
  const startThread = useNewThreadHandler();
  return async (
    group: EnvironmentTaskGroupShell,
    defaultProject: ScopedProjectRef | null,
  ): Promise<void> => {
    const show = (ref: ScopedThreadRef) => useRightPanelStore.getState().open(ref, "notice-board");
    const shown = shownMember(router.state.matches.at(-1)?.params ?? {}, group);
    if (shown !== null) {
      show(shown);
      return;
    }
    const latest = readThreadShells()
      .filter(
        (thread) =>
          thread.environmentId === group.environmentId &&
          thread.taskGroupId === group.id &&
          thread.archivedAt === null,
      )
      .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
    if (latest !== undefined) {
      const ref = scopeThreadRef(latest.environmentId, latest.id);
      show(ref);
      await router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(ref),
      });
      return;
    }
    const firstProject = readProjects().find(
      (project) => project.environmentId === group.environmentId && project.archivedAt == null,
    );
    const project =
      defaultProject?.environmentId === group.environmentId
        ? defaultProject
        : firstProject === undefined
          ? null
          : scopeProjectRef(firstProject.environmentId, firstProject.id);
    if (project === null) return;
    const started = await startThread(project, { taskGroupId: group.id });
    if (started !== null) show(scopeThreadRef(project.environmentId, started.threadId));
  };
}
