import type { ServerConfig } from "@t3tools/contracts/server";
import { resolveWorkspaceFilePath, workspaceRelativeFilePath } from "@t3tools/shared/path";

/** A path inside one project's notes folder, which the file panel edits as its own workspace. */
export interface ProjectNotesPath {
  readonly folder: string;
  /** The project's folder name, without the suffix that keeps it unique. */
  readonly name: string;
  /** Relative to `folder`; "." for the folder itself. */
  readonly relativePath: string;
}

export function projectNotesPath(
  path: string,
  config: Pick<ServerConfig, "projectNotesRoot"> | null | undefined,
): ProjectNotesPath | null {
  const root = config?.projectNotesRoot;
  if (root === undefined) return null;
  const inRoot = workspaceRelativeFilePath(path, root);
  if (inRoot === null || inRoot === ".") return null;
  const [folderName = "", ...rest] = inRoot.split("/");
  if (folderName === "" || folderName === "." || [folderName, ...rest].includes("..")) return null;
  return {
    folder: resolveWorkspaceFilePath(folderName, root),
    name: folderName.replace(/-[0-9a-f]{8}$/, ""),
    relativePath: rest.length === 0 ? "." : rest.join("/"),
  };
}

/** A path the notes panel reports, as the thread's file panel stores it: absolute. */
export function projectNotesHostPath(notes: ProjectNotesPath, relativePath: string): string {
  return relativePath === "" || relativePath === "."
    ? notes.folder
    : resolveWorkspaceFilePath(relativePath, notes.folder);
}
