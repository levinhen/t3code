import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId, TaskGroupId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { EnvironmentTaskGroupShell } from "@t3tools/client-runtime/state/task-groups";
import type { ComposerThreadDraftState, DraftThreadEnvMode } from "../composerDraftStore";

type ComposerModelSelectionState = Pick<
  ComposerThreadDraftState,
  "activeProvider" | "modelSelectionByProvider" | "modelSelectionExplicit"
>;

interface ThreadContextLike {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  taskGroupId?: TaskGroupId | null | undefined;
}

type TaskGroupLike = Pick<EnvironmentTaskGroupShell, "environmentId" | "id" | "archivedAt">;

interface NewThreadHandler {
  (
    projectRef: ScopedProjectRef,
    options?: {
      branch?: string | null;
      worktreePath?: string | null;
      envMode?: DraftThreadEnvMode;
      startFromOrigin?: boolean;
      taskGroupId?: TaskGroupId;
    },
  ): Promise<unknown>;
}

export interface ChatThreadActionContext {
  readonly activeDraftThread: ThreadContextLike | null;
  readonly activeThread: ThreadContextLike | undefined;
  readonly defaultProjectRef: ScopedProjectRef | null;
  readonly handleNewThread: NewThreadHandler;
  readonly taskGroups: ReadonlyArray<TaskGroupLike>;
}

export function resolveNewDraftStartFromOrigin(input: {
  envMode: DraftThreadEnvMode;
  newWorktreesStartFromOrigin: boolean;
}): boolean {
  return input.envMode === "worktree" && input.newWorktreesStartFromOrigin;
}

export function hasExplicitComposerModelSelection(
  draft: ComposerModelSelectionState | null | undefined,
): boolean {
  const activeProvider = draft?.activeProvider;
  return (
    draft?.modelSelectionExplicit === true &&
    activeProvider !== null &&
    activeProvider !== undefined &&
    draft.modelSelectionByProvider[activeProvider] !== undefined
  );
}

export function threadHasStarted(
  thread: Pick<EnvironmentThreadShell, "latestRun" | "itemCount" | "runtime"> | null | undefined,
): boolean {
  return Boolean(thread && (thread.latestRun !== null || thread.itemCount > 0 || thread.runtime));
}

/**
 * A draft is seeded from sticky state, project defaults, prompt links, or a carried selection.
 * That seed is what an unstarted thread sends; once the thread has started, its own selection
 * wins unless the user picked a model or traits for it.
 */
export function draftModelSelectionApplies(
  draft: Pick<ComposerThreadDraftState, "modelSelectionExplicit"> | null | undefined,
  threadStarted: boolean,
): boolean {
  return !threadStarted || draft?.modelSelectionExplicit === true;
}

export function resolveThreadActionProjectRef(
  context: Pick<
    ChatThreadActionContext,
    "activeDraftThread" | "activeThread" | "defaultProjectRef"
  >,
): ScopedProjectRef | null {
  if (context.activeThread) {
    return scopeProjectRef(context.activeThread.environmentId, context.activeThread.projectId);
  }
  if (context.activeDraftThread) {
    return scopeProjectRef(
      context.activeDraftThread.environmentId,
      context.activeDraftThread.projectId,
    );
  }
  return context.defaultProjectRef;
}

/**
 * The task group a thread started from this one joins: its own while that group is open.
 * The server takes any id, so a group this client cannot see is not carried either.
 */
export function openTaskGroupIdOf(
  thread: ThreadContextLike | null | undefined,
  taskGroups: ReadonlyArray<TaskGroupLike>,
): TaskGroupId | null {
  const taskGroupId = thread?.taskGroupId ?? null;
  if (!thread || taskGroupId === null) return null;
  const group = taskGroups.find(
    (candidate) => candidate.environmentId === thread.environmentId && candidate.id === taskGroupId,
  );
  return group !== undefined && group.archivedAt === null ? taskGroupId : null;
}

/** The viewed thread's open task group; a sent thread's own group wins over its old draft's. */
export function resolveThreadActionTaskGroupId(
  context: Pick<ChatThreadActionContext, "activeDraftThread" | "activeThread" | "taskGroups">,
): TaskGroupId | null {
  return openTaskGroupIdOf(context.activeThread ?? context.activeDraftThread, context.taskGroups);
}

export async function startNewThreadFromContext(
  context: ChatThreadActionContext,
): Promise<boolean> {
  const projectRef = resolveThreadActionProjectRef(context);
  if (!projectRef) {
    return false;
  }

  const taskGroupId = resolveThreadActionTaskGroupId(context);
  if (taskGroupId !== null) {
    await context.handleNewThread(projectRef, { taskGroupId });
    return true;
  }
  await context.handleNewThread(projectRef);
  return true;
}
