import { TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isProviderNativeSubagentThread, type OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type { RoomId } from "@t3tools/contracts/room";

export type ConversationScope = "room" | "family";
const FAMILY_PREFIX = "thread-family:";

export const familyRoomId = (root: ThreadId): RoomId => TaskGroupId.make(`${FAMILY_PREFIX}${root}`);
export const familyRootId = (roomId: RoomId): ThreadId | null =>
  roomId.startsWith(FAMILY_PREFIX) ? ThreadId.make(roomId.slice(FAMILY_PREFIX.length)) : null;

/** Whether a task `parentId` started belongs to the root thread's family room. */
export const isFamilyChild = (
  root: Pick<OrchestrationV2AppThread, "projectId">,
  parentId: ThreadId,
  child: Pick<
    OrchestrationV2AppThread,
    "archivedAt" | "creationSource" | "deletedAt" | "lineage" | "projectId"
  >,
): boolean =>
  child.deletedAt === null &&
  child.archivedAt === null &&
  child.projectId === root.projectId &&
  child.lineage.relationshipToParent === "subagent" &&
  child.lineage.parentThreadId === parentId &&
  !isProviderNativeSubagentThread(child);
