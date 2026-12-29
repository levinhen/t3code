import type { TaskGroupId } from "@t3tools/contracts/baseSchemas";
import { taskGroupFolderName } from "@t3tools/contracts/orchestrationTaskGroup";
import type { ServerConfig } from "@t3tools/contracts/server";
import { resolveWorkspaceFilePath } from "@t3tools/shared/path";

/** The task group's shared folder on its server's host, or null when that server does not say. */
export function taskGroupFolderPath(
  config: ServerConfig | null | undefined,
  taskGroupId: TaskGroupId,
): string | null {
  const root = config?.taskGroupFoldersRoot;
  const name = taskGroupFolderName(taskGroupId);
  return root === undefined || name === null ? null : resolveWorkspaceFilePath(name, root);
}
