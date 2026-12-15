import { workspaceTabOf, type WorkspaceTab } from "../layout/workspace/workspace-tabs-state";

/** The tab a page opened in the detail column belongs to. A thread opened from Status keeps it, so Back returns there. */
export function detailWorkspaceTab(
  routeName: string | undefined,
  workspace: { readonly isTabActive: (tab: WorkspaceTab) => boolean } | null,
): WorkspaceTab {
  return routeName === "Thread" && workspace?.isTabActive("status") === true
    ? "status"
    : workspaceTabOf(routeName);
}
