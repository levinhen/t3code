import { useAtomValue } from "@effect/atom-react";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import {
  compareTaskGroups,
  createEnvironmentTaskGroupAtoms,
  createTaskGroupEnvironmentAtoms,
  type EnvironmentTaskGroupShell,
} from "@t3tools/client-runtime/state/task-groups";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { environmentSnapshotAtom } from "./shell";

export type { EnvironmentTaskGroupShell };

const environmentTaskGroups = createEnvironmentTaskGroupAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  snapshotAtom: environmentSnapshotAtom,
});
export const taskGroupEnvironment = createTaskGroupEnvironmentAtoms(connectionAtomRuntime);

/** Every task group on the enabled environments, archived ones included. */
export const taskGroupsAtom = environmentTaskGroups.taskGroupsAtom;

/** An environment's open groups in list order; keeps its identity while they are unchanged. */
export const openTaskGroupsAtom = Atom.family((environmentId: EnvironmentId) => {
  let previous: ReadonlyArray<EnvironmentTaskGroupShell> = [];
  return Atom.make((get) => {
    const next = get(taskGroupsAtom)
      .filter((group) => group.environmentId === environmentId && group.archivedAt === null)
      .sort(compareTaskGroups);
    if (arrayElementsEqual(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`mobile:open-task-groups:${environmentId}`));
});

export function useTaskGroups(): ReadonlyArray<EnvironmentTaskGroupShell> {
  return useAtomValue(taskGroupsAtom);
}

export function useOpenTaskGroups(
  environmentId: EnvironmentId,
): ReadonlyArray<EnvironmentTaskGroupShell> {
  return useAtomValue(openTaskGroupsAtom(environmentId));
}

export function readTaskGroups(): ReadonlyArray<EnvironmentTaskGroupShell> {
  return appAtomRegistry.get(taskGroupsAtom);
}
