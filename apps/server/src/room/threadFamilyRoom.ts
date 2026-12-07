import { TaskGroupId, ThreadId, type RoomId } from "@t3tools/contracts";

export type ConversationScope = "room" | "family";
const FAMILY_PREFIX = "thread-family:";

export const familyRoomId = (root: ThreadId): RoomId => TaskGroupId.make(`${FAMILY_PREFIX}${root}`);
export const familyRootId = (roomId: RoomId): ThreadId | null =>
  roomId.startsWith(FAMILY_PREFIX) ? ThreadId.make(roomId.slice(FAMILY_PREFIX.length)) : null;
