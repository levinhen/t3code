import type { VcsStatusLocalResult } from "@t3tools/contracts/git";
import { isSameOrInsideProjectPath } from "@t3tools/shared/path";
import { mSource, msg, part, plural } from "gt-react";

import type { MessageResolver } from "./i18n/messages";
import type { Project, ThreadShell } from "./types";

export function getOrphanedWorktreePathForThread(
  threads: ReadonlyArray<Pick<ThreadShell, "id" | "worktreePath">>,
  threadId: ThreadShell["id"],
  projects: ReadonlyArray<Pick<Project, "workspaceRoot">> = [],
): string | null {
  const targetThread = threads.find((thread) => thread.id === threadId);
  if (!targetThread) {
    return null;
  }

  const targetWorktreePath = targetThread.worktreePath?.trim();
  if (!targetWorktreePath) {
    return null;
  }

  // Confirming deletion force-removes the folder, including any project or
  // other thread's checkout inside it.
  const isShared =
    threads.some(
      (thread) =>
        thread.id !== threadId &&
        thread.worktreePath !== null &&
        isSameOrInsideProjectPath(targetWorktreePath, thread.worktreePath),
    ) ||
    projects.some((project) =>
      isSameOrInsideProjectPath(targetWorktreePath, project.workspaceRoot),
    );

  return isShared ? null : targetWorktreePath;
}

export function formatWorktreePathForDisplay(worktreePath: string): string {
  const trimmed = worktreePath.trim();
  if (!trimmed) {
    return worktreePath;
  }

  const normalized = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = normalized.split("/");
  const lastPart = parts[parts.length - 1]?.trim() ?? "";
  return lastPart.length > 0 ? lastPart : trimmed;
}

/** Lines for the delete-worktree prompt: what the forced removal discards and what it keeps. */
export function describeWorktreeRemoval(
  input: {
    readonly branch: string | null;
    readonly status: Pick<VcsStatusLocalResult, "hasWorkingTreeChanges" | "workingTree"> | null;
  },
  resolve: MessageResolver = mSource,
): string[] {
  const lines: string[] = [];
  if (input.status?.hasWorkingTreeChanges) {
    const count = input.status.workingTree.files.length;
    lines.push(
      count > 0
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`It has uncommitted changes in ${{ count }} file, which deleting the worktree discards.`,
                other: part`It has uncommitted changes in ${{ count }} files, which deleting the worktree discards.`,
              },
            )}`,
          )
        : resolve(msg("It has uncommitted changes, which deleting the worktree discards.")),
    );
  }
  if (input.branch) {
    lines.push(resolve(msg`Commits stay on its branch, ${{ branch: input.branch }}.`));
  }
  return lines.length > 0 ? [...lines, ""] : lines;
}
