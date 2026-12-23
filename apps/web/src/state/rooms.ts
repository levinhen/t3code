import { useAtom, useAtomValue } from "@effect/atom-react";
import {
  createRoomEnvironmentAtoms,
  type RoomViewState,
} from "@t3tools/client-runtime/state/rooms";
import type {
  EnvironmentId,
  OrchestrationV2ThreadProjection,
  TaskGroupId,
  ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useConnectedEnvironmentIds } from "./environments";
import { useServerConfigs } from "./entities";
import { environmentThreadStateAtom } from "./threads";

export type { RoomViewState };

export const roomEnvironment = createRoomEnvironmentAtoms(connectionAtomRuntime);

const NO_ROOM: Atom.Atom<AsyncResult.AsyncResult<RoomViewState, unknown>> = Atom.make(
  AsyncResult.initial<RoomViewState, unknown>(),
).pipe(Atom.withLabel("web-room:none"));

/** The live room, or `initial` while it loads; `failure` when room chat is not on for it. */
export function useRoom(
  environmentId: EnvironmentId | null,
  roomId: TaskGroupId | null,
): AsyncResult.AsyncResult<RoomViewState, unknown> {
  const atom: Atom.Atom<AsyncResult.AsyncResult<RoomViewState, unknown>> =
    environmentId === null || roomId === null
      ? NO_ROOM
      : roomEnvironment.room({ environmentId, input: { roomId } });
  return useAtomValue(atom);
}

/** Resubscribes a room once its chat is on: a subscription made while it was off stays failed. */
export function refreshRoom(environmentId: EnvironmentId, roomId: TaskGroupId): void {
  appAtomRegistry.refresh(roomEnvironment.room({ environmentId, input: { roomId } }));
}

/** A notice being edited, and the revision the edit started from. */
export interface RoomNoticeDraft {
  readonly text: string;
  readonly revision: number;
}

const roomNoticeDraftAtom = Atom.family((key: string) =>
  Atom.make<RoomNoticeDraft | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`web-room-notice-draft:${key}`),
  ),
);

/** One draft per room, so leaving the board or closing the thread details card keeps it. */
export function useRoomNoticeDraft(environmentId: EnvironmentId, roomId: TaskGroupId) {
  return useAtom(roomNoticeDraftAtom(`${environmentId}\n${roomId}`));
}

/** Connected environments whose server lets a task group turn room chat on. */
export function useRoomEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  const connectedIds = useConnectedEnvironmentIds();
  const configs = useServerConfigs();
  return connectedIds.filter((id) => configs.get(id)?.settings?.roomsEnabled === true);
}

/** Members a room view follows live at once; others show their room messages and status only. */
const ROOM_LIVE_MEMBER_LIMIT = 8;

export interface RoomMemberThread {
  readonly threadId: ThreadId;
  readonly projection: OrchestrationV2ThreadProjection | null;
}

const NO_MEMBER_THREADS: ReadonlyArray<RoomMemberThread> = [];
const memberThreadsAtom = Atom.family((key: string) => {
  const [environmentId, ...threadIds] = key.split("\n") as [EnvironmentId, ...Array<ThreadId>];
  return Atom.make((get): ReadonlyArray<RoomMemberThread> =>
    threadIds.map((threadId) => {
      const result = get(environmentThreadStateAtom(environmentId, threadId));
      const data = AsyncResult.isSuccess(result) ? result.value.data : Option.none();
      return { threadId, projection: Option.getOrNull(data) };
    }),
  ).pipe(Atom.withLabel(`web-room-member-threads:${key}`));
});
const NO_MEMBER_THREADS_ATOM = Atom.make(NO_MEMBER_THREADS).pipe(
  Atom.withLabel("web-room-member-threads:none"),
);

/** The live detail of the room's members, which keeps their thread subscriptions open. */
export function useRoomMemberThreads(
  environmentId: EnvironmentId,
  threadIds: ReadonlyArray<ThreadId>,
): ReadonlyArray<RoomMemberThread> {
  const followed = threadIds.slice(0, ROOM_LIVE_MEMBER_LIMIT);
  return useAtomValue(
    followed.length === 0
      ? NO_MEMBER_THREADS_ATOM
      : memberThreadsAtom([environmentId, ...followed].join("\n")),
  );
}
