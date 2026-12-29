import type { EnvironmentId, ProjectId, TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { TaskGroupColor, type OrchestrationTaskGroupShell } from "@t3tools/contracts/orchestrationTaskGroup";
import type { OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import type { SidebarRowLayout, SidebarRowToken } from "../threadRowLayout.ts";
import { enabledEnvironmentIds, type EnvironmentCatalogState } from "./connections.ts";
import { arrayElementsEqual } from "./entities.ts";
import type { EnvironmentTaskGroupShell } from "./models.ts";
import { createAtomCommandScheduler, createEnvironmentRpcCommand } from "./runtime.ts";
import {
  sortActiveThreadsByOrderKey,
  sortSettledThreads,
  toSortableTimestamp,
} from "./threadSort.ts";

export type { EnvironmentTaskGroupShell } from "./models.ts";

const EMPTY_GROUPS: ReadonlyArray<OrchestrationTaskGroupShell> = [];

type TaskGroupRef = Pick<
  OrchestrationTaskGroupShell,
  "id" | "archivedAt" | "pinnedAt" | "createdAt"
> & {
  readonly environmentId: EnvironmentId;
};

type TaskGroupMemberThread = Parameters<typeof sortActiveThreadsByOrderKey>[0][number] &
  Parameters<typeof sortSettledThreads>[0][number] & {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly taskGroupId?: TaskGroupId | null | undefined;
    readonly snoozedAt?: string | null | undefined;
  };

export const taskGroupKey = (environmentId: EnvironmentId, taskGroupId: TaskGroupId) =>
  `${environmentId}:${taskGroupId}`;

export function threadTaskGroupKey(thread: {
  readonly environmentId: EnvironmentId;
  readonly taskGroupId?: TaskGroupId | null | undefined;
}): string | null {
  return thread.taskGroupId == null ? null : taskGroupKey(thread.environmentId, thread.taskGroupId);
}

export interface TaskGroupBlock<G, T> {
  readonly key: string;
  readonly group: G;
  /** Members still in play, in the Active list's order. */
  readonly openThreads: readonly T[];
  /** Settled members, newest first; they fold at the bottom of the group. */
  readonly settledThreads: readonly T[];
}

/**
 * Whether every member works in one project, so no row has to name it. Projects of one repository
 * still count apart: each shows its own name.
 */
export function taskGroupSharesProject(
  block: Pick<
    TaskGroupBlock<unknown, { readonly projectId: ProjectId }>,
    "openThreads" | "settledThreads"
  >,
): boolean {
  const members = [...block.openThreads, ...block.settledThreads];
  return members.every((thread) => thread.projectId === members[0]?.projectId);
}

/**
 * The one-line row for members of a group that shares a project: `layout` without the project, its
 * other items as badges. They sit on their own line, which folds onto the title's and lets web wrap
 * them when the title runs short.
 */
export function taskGroupOneLineRowLayout(layout: SidebarRowLayout): SidebarRowLayout {
  const shown = [...layout.top, ...layout.middle, ...layout.bottom];
  const only = (id: SidebarRowToken["id"]) => shown.filter((token) => token.id === id);
  return {
    top: [
      ...only("title").map((token) => ({ ...token, form: "truncate" as const })),
      ...only("time"),
    ],
    middle: [],
    bottom: shown.flatMap((token) => {
      switch (token.id) {
        case "title":
        case "time":
        case "projectIcon":
        case "projectName":
        case "spacer":
          return [];
        case "environment":
        case "branch":
          return [{ ...token, form: "compact" as const }];
        default:
          return [token];
      }
    }),
    hidden: [...layout.hidden, ...only("projectIcon"), ...only("projectName")],
    keepLines: [],
  };
}

const latestMs = (times: ReadonlyArray<string | null | undefined>) =>
  Math.max(...times.map((time) => toSortableTimestamp(time ?? undefined) ?? -Infinity));

/**
 * Pulls live groups' members out of the thread list. A group whose open members are all snoozed
 * goes whole to `snoozedBlocks`, but only when a snooze left it that way: settling its last awake
 * member keeps it in place. Otherwise its snoozed members stay in the rest, waiting in the Snoozed
 * shelf alone until they wake. Archived groups list nothing.
 */
export function partitionTaskGroupMembers<
  G extends TaskGroupRef,
  T extends TaskGroupMemberThread,
>(input: {
  readonly threads: readonly T[];
  readonly groups: readonly G[];
  readonly isSnoozed: (thread: T) => boolean;
  readonly isSettled: (thread: T) => boolean;
  /** Under a project filter, a group with no member in scope is hidden. */
  readonly keepEmptyGroups: boolean;
  /** A thread held in place by a drop that is taking it out of its group. */
  readonly leavingKey?: string | null;
}): {
  readonly blocks: readonly TaskGroupBlock<G, T>[];
  /** Groups snoozed whole; their `openThreads` are the snoozed members. */
  readonly snoozedBlocks: readonly TaskGroupBlock<G, T>[];
  readonly memberKeys: ReadonlySet<string>;
  readonly rest: readonly T[];
} {
  const live = new Map(
    input.groups
      .filter((group) => group.archivedAt === null)
      .map((group) => [taskGroupKey(group.environmentId, group.id), group] as const),
  );
  if (live.size === 0) {
    return { blocks: [], snoozedBlocks: [], memberKeys: new Set(), rest: input.threads };
  }
  const open = new Map<string, T[]>();
  const snoozed = new Map<string, T[]>();
  const settled = new Map<string, T[]>();
  const push = (target: Map<string, T[]>, key: string, thread: T) => {
    const list = target.get(key);
    if (list) list.push(thread);
    else target.set(key, [thread]);
  };
  for (const thread of input.threads) {
    const key = threadTaskGroupKey(thread);
    const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    if (key === null || !live.has(key) || threadKey === input.leavingKey) continue;
    push(input.isSnoozed(thread) ? snoozed : input.isSettled(thread) ? settled : open, key, thread);
  }
  const memberKeys = new Set<string>();
  const addMembers = (threads: readonly T[]) => {
    for (const thread of threads) {
      memberKeys.add(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)));
    }
  };
  const blocks: TaskGroupBlock<G, T>[] = [];
  const snoozedBlocks: TaskGroupBlock<G, T>[] = [];
  for (const [key, group] of live) {
    const openThreads = open.get(key) ?? [];
    const snoozedThreads = snoozed.get(key) ?? [];
    const settledThreads = settled.get(key) ?? [];
    const whollySnoozed =
      openThreads.length === 0 &&
      snoozedThreads.length > 0 &&
      latestMs(snoozedThreads.map((thread) => thread.snoozedAt)) >=
        latestMs(settledThreads.map((thread) => thread.settledAt));
    if (
      !whollySnoozed &&
      !input.keepEmptyGroups &&
      openThreads.length + settledThreads.length === 0
    )
      continue;
    const members = whollySnoozed ? snoozedThreads : openThreads;
    addMembers(members);
    addMembers(settledThreads);
    (whollySnoozed ? snoozedBlocks : blocks).push({
      key,
      group,
      openThreads: sortActiveThreadsByOrderKey(members),
      settledThreads: sortSettledThreads(settledThreads),
    });
  }
  const byGroup = (left: TaskGroupBlock<G, T>, right: TaskGroupBlock<G, T>) =>
    compareTaskGroups(left.group, right.group);
  return {
    blocks: blocks.sort(byGroup),
    snoozedBlocks: snoozedBlocks.sort(byGroup),
    memberKeys,
    rest:
      memberKeys.size === 0
        ? input.threads
        : input.threads.filter(
            (thread) =>
              !memberKeys.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))),
          ),
  };
}

/** Pinned groups first, oldest pin on top; then the newest group first. Activity never reorders. */
export function compareTaskGroups(left: TaskGroupRef, right: TaskGroupRef): number {
  if ((left.pinnedAt === null) !== (right.pinnedAt === null))
    return left.pinnedAt === null ? 1 : -1;
  if (left.pinnedAt !== null && right.pinnedAt !== null && left.pinnedAt !== right.pinnedAt) {
    return left.pinnedAt < right.pinnedAt ? -1 : 1;
  }
  if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? 1 : -1;
  return left.id.localeCompare(right.id);
}

/** Like Chrome's tab groups, a new group takes the first colour its environment is not using. */
export function nextTaskGroupColor(used: Iterable<TaskGroupColor>): TaskGroupColor {
  const counts = new Map<TaskGroupColor, number>();
  for (const color of used) counts.set(color, (counts.get(color) ?? 0) + 1);
  const palette = TaskGroupColor.literals.filter((color) => color !== "slate");
  let best = palette[0] ?? "blue";
  for (const color of palette) {
    if ((counts.get(color) ?? 0) < (counts.get(best) ?? 0)) best = color;
  }
  return best;
}

export function createEnvironmentTaskGroupAtoms(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly snapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>;
}) {
  const groupRowsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(input.snapshotAtom(environmentId))?.taskGroups ?? EMPTY_GROUPS),
  );
  const environmentTaskGroupsAtom = Atom.family((environmentId: EnvironmentId) => {
    const scopedRows = new WeakMap<OrchestrationTaskGroupShell, EnvironmentTaskGroupShell>();
    return Atom.make((get) =>
      get(groupRowsAtom(environmentId)).map((row) => {
        let scoped = scopedRows.get(row);
        if (scoped === undefined) {
          scoped = { ...row, environmentId };
          scopedRows.set(row, scoped);
        }
        return scoped;
      }),
    ).pipe(Atom.withLabel(`environment-task-groups:${environmentId}`));
  });
  const environmentTaskGroupIndexAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get): ReadonlyMap<TaskGroupId, EnvironmentTaskGroupShell> =>
        new Map(get(environmentTaskGroupsAtom(environmentId)).map((group) => [group.id, group])),
    ).pipe(Atom.withLabel(`environment-task-group-index:${environmentId}`)),
  );
  const taskGroupAtomFamily = Atom.family((environmentId: EnvironmentId) =>
    Atom.family((taskGroupId: TaskGroupId) =>
      Atom.make(
        (get) => get(environmentTaskGroupIndexAtom(environmentId)).get(taskGroupId) ?? null,
      ),
    ),
  );
  let previous: ReadonlyArray<EnvironmentTaskGroupShell> = [];
  const taskGroupsAtom = Atom.make((get) => {
    const next = [...enabledEnvironmentIds(get(input.catalogValueAtom))].flatMap((environmentId) =>
      get(environmentTaskGroupsAtom(environmentId)),
    );
    if (arrayElementsEqual(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel("environment-task-group-list"));

  return {
    environmentTaskGroupsAtom,
    environmentTaskGroupIndexAtom,
    taskGroupsAtom,
    taskGroupAtom: (ref: {
      readonly environmentId: EnvironmentId;
      readonly taskGroupId: TaskGroupId;
    }) => taskGroupAtomFamily(ref.environmentId)(ref.taskGroupId),
  };
}

export function createTaskGroupEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial" as const,
    key: ({
      environmentId,
      input,
    }: {
      environmentId: EnvironmentId;
      input: { readonly taskGroupId?: TaskGroupId };
    }) => JSON.stringify([environmentId, input.taskGroupId]),
  };
  return {
    createTaskGroup: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:task-group:create",
      tag: WS_METHODS.taskGroupCreate,
      scheduler,
      concurrency,
    }),
    updateTaskGroup: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:task-group:update",
      tag: WS_METHODS.taskGroupUpdate,
      scheduler,
      concurrency,
    }),
    deleteTaskGroup: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:task-group:delete",
      tag: WS_METHODS.taskGroupDelete,
      scheduler,
      concurrency,
    }),
    undeleteTaskGroup: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:task-group:undelete",
      tag: WS_METHODS.taskGroupUndelete,
      scheduler,
      concurrency,
    }),
    // Waits for the new name, so it stays off the group's lane and repeat clicks share one run.
    regenerateTaskGroupTitle: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:task-group:regenerate-title",
      tag: WS_METHODS.taskGroupRegenerateTitle,
      scheduler,
      concurrency: { mode: "singleFlight", key: concurrency.key },
    }),
  };
}
