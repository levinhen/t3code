export {
  compareTaskGroups,
  partitionTaskGroupMembers,
  taskGroupKey,
  taskGroupOneLineRowLayout,
  taskGroupSharesProject,
  threadTaskGroupKey,
} from "@t3tools/client-runtime/state/task-groups";

/** The group's sidebar tree row; its member rows name it as their parent. */
export const sidebarTaskGroupRowId = (key: string) => `task-group:${key}`;

/** A whole group block accepts a dragged thread as a new member. */
export const sidebarTaskGroupDropId = (key: string) => `task-group-drop:${key}`;
export const sidebarTaskGroupDropKey = (id: string) =>
  id.startsWith("task-group-drop:") ? id.slice("task-group-drop:".length) : null;

/** The left half of a covered row: group the dragged thread with that row's thread. */
export const sidebarJoinId = (threadKey: string) => `join:${threadKey}`;
export const sidebarJoinKey = (id: string) => (id.startsWith("join:") ? id.slice(5) : null);

/** Members split by working folder, in order of each folder's first member. */
export function groupTaskGroupThreadsByFolder<T>(
  threads: readonly T[],
  folderKeyOf: (thread: T) => string,
): Array<{ readonly folderKey: string; readonly threads: T[] }> {
  const byFolder = new Map<string, T[]>();
  for (const thread of threads) {
    const key = folderKeyOf(thread);
    const list = byFolder.get(key);
    if (list) list.push(thread);
    else byFolder.set(key, [thread]);
  }
  return [...byFolder].map(([folderKey, list]) => ({ folderKey, threads: list }));
}
