import { useAtom, useAtomValue } from "@effect/atom-react";
import {
  createRoomEnvironmentAtoms,
  type RoomViewState,
} from "@t3tools/client-runtime/state/rooms";
import type { EnvironmentId, TaskGroupId } from "@t3tools/contracts/baseSchemas";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useConnectedEnvironmentIds } from "./environments";
import { useServerConfigs } from "./entities";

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

/** One draft per room, so closing the side panel or switching threads keeps it. */
export function useRoomNoticeDraft(environmentId: EnvironmentId, roomId: TaskGroupId) {
  return useAtom(roomNoticeDraftAtom(`${environmentId}\n${roomId}`));
}

/** Connected environments whose server lets a task group turn room chat on. */
export function useRoomEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  const connectedIds = useConnectedEnvironmentIds();
  const configs = useServerConfigs();
  return connectedIds.filter((id) => configs.get(id)?.settings?.roomsEnabled === true);
}
