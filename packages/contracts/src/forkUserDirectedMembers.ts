import type { OrchestrationV2Subagent, OrchestrationV2ThreadShell } from "./orchestrationV2.ts";

/** A model the user invited in the composer. Task groups are inherited from the host. */
export function isUserDirectedMemberThread(
  thread: Pick<OrchestrationV2ThreadShell, "lineage" | "createdBy" | "creationSource">,
): boolean {
  return (
    thread.lineage.relationshipToParent === "subagent" &&
    thread.lineage.sideChat !== true &&
    thread.createdBy === "user" &&
    (thread.creationSource === "web" || thread.creationSource === "mobile")
  );
}

/** The parent keeps one runless task per message addressed to a member. */
export function isUserDirectedMemberSubagent(
  task: Pick<OrchestrationV2Subagent, "runId" | "origin" | "createdBy" | "childThreadId">,
): boolean {
  return (
    task.runId === null &&
    task.origin === "app_owned" &&
    task.createdBy === "user" &&
    task.childThreadId !== null
  );
}

export function isUserDirectedMemberItem(item: {
  readonly type: string;
  readonly origin?: string;
  readonly runId?: string | null;
}): boolean {
  return item.type === "subagent" && item.origin === "app_owned" && item.runId === null;
}
