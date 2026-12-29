import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, TaskGroupId } from "@t3tools/contracts/baseSchemas";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../state/atom-registry";

/** The task group a new thread joins: none, an open one, or a new one made on send. */
export type NewTaskGroupChoice =
  | { readonly kind: "none" }
  | { readonly kind: "new" }
  | { readonly kind: "existing"; readonly taskGroupId: TaskGroupId };

export const NO_TASK_GROUP: NewTaskGroupChoice = { kind: "none" };

/**
 * The choice as it applies to the draft's environment now. A group on another environment, or
 * one completed since it was picked, reads as none, so what the picker shows is what is sent.
 */
export function resolveNewTaskGroupChoice(
  choice: NewTaskGroupChoice,
  environmentId: EnvironmentId | null,
  groups: ReadonlyArray<{
    readonly id: TaskGroupId;
    readonly environmentId: EnvironmentId;
    readonly archivedAt: string | null;
  }>,
): NewTaskGroupChoice {
  if (choice.kind !== "existing") return choice;
  return groups.some(
    (group) =>
      group.id === choice.taskGroupId &&
      group.environmentId === environmentId &&
      group.archivedAt === null,
  )
    ? choice
    : NO_TASK_GROUP;
}

/** A queued thread creation, placed in a task group. */
export function withCreationTaskGroup<
  T extends { readonly creation?: { readonly taskGroupId?: TaskGroupId | null } | undefined },
>(message: T, taskGroupId: TaskGroupId): T {
  return message.creation === undefined
    ? message
    : { ...message, creation: { ...message.creation, taskGroupId } };
}

// Per draft for this app session; a draft reopened after a restart starts with no group.
const newTaskGroupChoicesAtom = Atom.make<Readonly<Record<string, NewTaskGroupChoice>>>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:new-task-group-choices"),
);

export function useNewTaskGroupChoice(draftKey: string | null): NewTaskGroupChoice {
  const choices = useAtomValue(newTaskGroupChoicesAtom);
  return (draftKey === null ? undefined : choices[draftKey]) ?? NO_TASK_GROUP;
}

export function readNewTaskGroupChoice(draftKey: string): NewTaskGroupChoice {
  return appAtomRegistry.get(newTaskGroupChoicesAtom)[draftKey] ?? NO_TASK_GROUP;
}

export function setNewTaskGroupChoice(draftKey: string, choice: NewTaskGroupChoice): void {
  const current = appAtomRegistry.get(newTaskGroupChoicesAtom);
  if (choice.kind === "none") {
    if (!(draftKey in current)) return;
    const { [draftKey]: _cleared, ...rest } = current;
    appAtomRegistry.set(newTaskGroupChoicesAtom, rest);
    return;
  }
  appAtomRegistry.set(newTaskGroupChoicesAtom, { ...current, [draftKey]: choice });
}
