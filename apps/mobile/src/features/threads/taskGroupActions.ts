import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommand,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import {
  nextTaskGroupColor,
  taskGroupKey,
  type EnvironmentTaskGroupShell,
} from "@t3tools/client-runtime/state/task-groups";
import type { EnvironmentId, TaskGroupId } from "@t3tools/contracts/baseSchemas";
import type { TaskGroupColor, TaskGroupUpdateInput } from "@t3tools/contracts/orchestrationTaskGroup";
import * as Haptics from "expo-haptics";
import { getMessages, msg, type M, type Msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { readTaskGroups, taskGroupEnvironment } from "../../state/taskGroups";
import { threadEnvironment } from "../../state/threads";
import { showThreadUndoNotice } from "../home/thread-undo-notice";
import {
  readNewTaskGroupChoice,
  resolveNewTaskGroupChoice,
  setNewTaskGroupChoice,
  withCreationTaskGroup,
} from "./new-task-group-choice";
import { setTaskGroupCollapsed } from "./thread-list-task-group-ui";

type GroupableThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "title" | "taskGroupId" | "sidebarParent"
>;

/** Runs a command and tells the user when it fails. */
export async function runTaskGroupCommand<W, A, E>(
  command: AtomCommand<W, A, E>,
  input: W,
  failureTitle: Msg | string,
): Promise<AtomCommandResult<A, E>> {
  const result = await runAtomCommand(appAtomRegistry, command, input, { reportFailure: false });
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    const m = await getMessages();
    const error = squashAtomCommandFailure(result);
    Dialog.alert(
      m(failureTitle),
      (error instanceof Error ? errorDisplayMessage(error, m) : null) ??
        m(msg("Check the connection and try again.")),
    );
  }
  return result;
}

function selectionHaptic() {
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
}

/** The colour a new group in this environment takes, like Chrome's tab groups. */
export function newTaskGroupColor(environmentId: EnvironmentId): TaskGroupColor {
  return nextTaskGroupColor(
    readTaskGroups()
      .filter((group) => group.environmentId === environmentId && group.archivedAt === null)
      .map((group) => group.color),
  );
}

// A thread shown under its parent leaves the tree first, or its group would not show it.
async function promoteForGrouping(thread: GroupableThread): Promise<boolean> {
  if (thread.sidebarParent?.kind !== "thread") return true;
  const result = await runTaskGroupCommand(
    threadEnvironment.setSidebarParent,
    {
      environmentId: thread.environmentId,
      input: { threadId: thread.id, parent: { kind: "top_level" } },
    },
    msg("Could not add thread to task group"),
  );
  return result._tag === "Success";
}

export async function joinTaskGroup(
  thread: GroupableThread,
  group: EnvironmentTaskGroupShell,
): Promise<void> {
  if (thread.taskGroupId === group.id) return;
  selectionHaptic();
  setTaskGroupCollapsed(taskGroupKey(group.environmentId, group.id), false);
  if (!(await promoteForGrouping(thread))) return;
  await runTaskGroupCommand(
    threadEnvironment.setTaskGroup,
    {
      environmentId: thread.environmentId,
      input: { threadId: thread.id, taskGroupId: group.id },
    },
    msg("Could not add thread to task group"),
  );
}

/** The server names the group from its threads. */
export async function startTaskGroup(thread: GroupableThread): Promise<void> {
  selectionHaptic();
  if (!(await promoteForGrouping(thread))) return;
  await runTaskGroupCommand(
    taskGroupEnvironment.createTaskGroup,
    {
      environmentId: thread.environmentId,
      input: { threadIds: [thread.id], color: newTaskGroupColor(thread.environmentId) },
    },
    msg("Could not create task group"),
  );
}

export async function leaveTaskGroup(thread: GroupableThread): Promise<void> {
  selectionHaptic();
  await runTaskGroupCommand(
    threadEnvironment.setTaskGroup,
    { environmentId: thread.environmentId, input: { threadId: thread.id, taskGroupId: null } },
    msg("Could not remove thread from task group"),
  );
}

function updateTaskGroup(
  group: EnvironmentTaskGroupShell,
  input: Omit<TaskGroupUpdateInput, "taskGroupId">,
) {
  return runTaskGroupCommand(
    taskGroupEnvironment.updateTaskGroup,
    { environmentId: group.environmentId, input: { taskGroupId: group.id, ...input } },
    msg("Could not update task group"),
  );
}

export function renameTaskGroup(group: EnvironmentTaskGroupShell, m: M): void {
  Dialog.prompt({
    title: m(msg("Rename task group")),
    initialValue: group.title,
    confirmText: m(msg({ context: "verb, confirms renaming a task group" })`Rename`),
    onConfirm: (value) => {
      const title = value.trim();
      if (title.length === 0 || title === group.title) return;
      selectionHaptic();
      void updateTaskGroup(group, { title });
    },
  });
}

export function regenerateTaskGroupTitle(group: EnvironmentTaskGroupShell): void {
  void runTaskGroupCommand(
    taskGroupEnvironment.regenerateTaskGroupTitle,
    { environmentId: group.environmentId, input: { taskGroupId: group.id } },
    msg("Could not regenerate the task group name"),
  );
}

export function setTaskGroupPinned(group: EnvironmentTaskGroupShell, pinned: boolean): void {
  selectionHaptic();
  void updateTaskGroup(group, { pinned });
}

export function setTaskGroupColor(group: EnvironmentTaskGroupShell, color: TaskGroupColor): void {
  if (color === group.color) return;
  selectionHaptic();
  void updateTaskGroup(group, { color });
}

/** Completing settles the members and deletes the shared folder; restoring undoes both. */
export function completeTaskGroup(group: EnvironmentTaskGroupShell): void {
  selectionHaptic();
  void updateTaskGroup(group, { archived: true, settleMemberThreads: true });
}

export function restoreTaskGroup(group: EnvironmentTaskGroupShell): void {
  selectionHaptic();
  setTaskGroupCollapsed(taskGroupKey(group.environmentId, group.id), false);
  void updateTaskGroup(group, { archived: false });
}

/** Ungroups at once; the notice's Undo brings the group and its threads back. */
export function ungroupTaskGroup(group: EnvironmentTaskGroupShell): void {
  selectionHaptic();
  const claim = ThreadUndo.begin("ungroup", taskGroupKey(group.environmentId, group.id));
  void runTaskGroupCommand(
    taskGroupEnvironment.deleteTaskGroup,
    { environmentId: group.environmentId, input: { taskGroupId: group.id } },
    msg("Could not ungroup threads"),
  ).then((result) => {
    // Servers that cannot undo a delete do not report the threads it took out.
    const threadIds = result._tag === "Success" ? result.value.threadIds : undefined;
    if (threadIds === undefined) return claim.finish();
    showThreadUndoNotice({
      action: "Ungrouped",
      claim,
      undo: async () => {
        await runTaskGroupCommand(
          taskGroupEnvironment.undeleteTaskGroup,
          { environmentId: group.environmentId, input: { taskGroupId: group.id, threadIds } },
          msg("Could not undo ungroup"),
        );
      },
    });
  });
}

/**
 * The queued task placed in the group its draft chose, making the new group the draft asked for.
 * The draft then keeps that group, so a send that fails after this retries into it, not a second
 * one. Null when the group could not be made; the user has been told.
 */
export async function withDraftTaskGroup<
  T extends {
    readonly environmentId: EnvironmentId;
    readonly creation?: { readonly taskGroupId?: TaskGroupId | null } | undefined;
  },
>(draftKey: string, message: T): Promise<T | null> {
  const environmentId = message.environmentId;
  const choice = resolveNewTaskGroupChoice(
    readNewTaskGroupChoice(draftKey),
    environmentId,
    readTaskGroups(),
  );
  if (choice.kind === "none" || message.creation === undefined) return message;
  if (choice.kind === "existing") return withCreationTaskGroup(message, choice.taskGroupId);
  const result = await runTaskGroupCommand(
    taskGroupEnvironment.createTaskGroup,
    { environmentId, input: { color: newTaskGroupColor(environmentId) } },
    msg("Could not create task group"),
  );
  if (result._tag === "Failure") return null;
  const taskGroupId = result.value.taskGroup.id;
  setNewTaskGroupChoice(draftKey, { kind: "existing", taskGroupId });
  setTaskGroupCollapsed(taskGroupKey(environmentId, taskGroupId), false);
  return withCreationTaskGroup(message, taskGroupId);
}
