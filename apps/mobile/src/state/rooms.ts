import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import {
  createRoomEnvironmentAtoms,
  type RoomViewState,
} from "@t3tools/client-runtime/state/rooms";
import type { EnvironmentId, RunId, TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationTaskGroupShell } from "@t3tools/contracts/orchestrationTaskGroup";
import type { OrchestrationV2Run, OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { environmentThreads, environmentThreadShells, threadEnvironment } from "./threads";

export type { RoomViewState };

export const roomEnvironment = createRoomEnvironmentAtoms(connectionAtomRuntime);

const NO_ROOM: Atom.Atom<AsyncResult.AsyncResult<RoomViewState, unknown>> = Atom.make(
  AsyncResult.initial<RoomViewState, unknown>(),
).pipe(Atom.withLabel("mobile-room:none"));

/** The live room, or `initial` while it loads; `failure` when room chat is not on for it. */
export function useRoom(
  environmentId: EnvironmentId | null,
  roomId: TaskGroupId | null,
): AsyncResult.AsyncResult<RoomViewState, unknown> {
  return useAtomValue(
    environmentId === null || roomId === null
      ? NO_ROOM
      : roomEnvironment.room({ environmentId, input: { roomId } }),
  );
}

/** Resubscribes a room once its chat is on: a subscription made while it was off stays failed. */
export function refreshRoom(environmentId: EnvironmentId, roomId: TaskGroupId): void {
  appAtomRegistry.refresh(roomEnvironment.room({ environmentId, input: { roomId } }));
}

const roomKey = (environmentId: EnvironmentId, ...ids: ReadonlyArray<string>) =>
  [environmentId, ...ids].join("\n");

const taskGroupAtom = Atom.family((key: string) => {
  const [environmentId, taskGroupId] = key.split("\n") as [EnvironmentId, TaskGroupId];
  return Atom.make(
    (get): OrchestrationTaskGroupShell | null =>
      get(threadEnvironment.snapshotAtom(environmentId))?.taskGroups?.find(
        (group) => group.id === taskGroupId,
      ) ?? null,
  ).pipe(Atom.withLabel(`mobile-room-task-group:${key}`));
});
const NO_TASK_GROUP = Atom.make<OrchestrationTaskGroupShell | null>(null).pipe(
  Atom.withLabel("mobile-room-task-group:none"),
);

/** The task group a room belongs to, from its environment's shell. */
export function useRoomTaskGroup(
  environmentId: EnvironmentId | null,
  taskGroupId: TaskGroupId | null | undefined,
): OrchestrationTaskGroupShell | null {
  return useAtomValue(
    environmentId === null || taskGroupId == null
      ? NO_TASK_GROUP
      : taskGroupAtom(roomKey(environmentId, taskGroupId)),
  );
}

const projectionOf = <E>(
  result: AsyncResult.AsyncResult<EnvironmentThreadState, E>,
): OrchestrationV2ThreadProjection | null =>
  AsyncResult.isSuccess(result) ? Option.getOrNull(result.value.data) : null;

/** Members a room follows live at once; others show their room messages and status only. */
const ROOM_LIVE_MEMBER_LIMIT = 8;

export interface RoomMemberThreadRuns {
  readonly threadId: ThreadId;
  /** Null while the member's thread has not loaded. */
  readonly runs: ReadonlyArray<OrchestrationV2Run> | null;
}

const NO_MEMBER_RUNS: ReadonlyArray<RoomMemberThreadRuns> = [];
// A member's runs keep their identity while its turn streams, so the room's timeline is rebuilt
// on run changes only, not on every streamed word.
const memberRunsAtom = Atom.family((key: string) => {
  const [environmentId, ...threadIds] = key.split("\n") as [EnvironmentId, ...Array<ThreadId>];
  let previous: ReadonlyArray<RoomMemberThreadRuns> = NO_MEMBER_RUNS;
  return Atom.make((get): ReadonlyArray<RoomMemberThreadRuns> => {
    const next = threadIds.map((threadId) => ({
      threadId,
      runs: projectionOf(get(environmentThreads.stateAtom(environmentId, threadId)))?.runs ?? null,
    }));
    if (
      next.length === previous.length &&
      next.every((entry, index) => entry.runs === previous[index]!.runs)
    ) {
      return previous;
    }
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`mobile-room-member-runs:${key}`));
});
const NO_MEMBER_RUNS_ATOM = Atom.make(NO_MEMBER_RUNS).pipe(
  Atom.withLabel("mobile-room-member-runs:none"),
);

/** The runs of the room's first members, which keeps their thread subscriptions open. */
export function useRoomMemberRuns(
  environmentId: EnvironmentId,
  threadIds: ReadonlyArray<ThreadId>,
): ReadonlyArray<RoomMemberThreadRuns> {
  const followed = threadIds.slice(0, ROOM_LIVE_MEMBER_LIMIT);
  return useAtomValue(
    followed.length === 0
      ? NO_MEMBER_RUNS_ATOM
      : memberRunsAtom(roomKey(environmentId, ...followed)),
  );
}

const NO_SHELLS: ReadonlyArray<EnvironmentThreadShell | null> = [];
const memberShellsAtom = Atom.family((key: string) => {
  const [environmentId, ...threadIds] = key.split("\n") as [EnvironmentId, ...Array<ThreadId>];
  let previous: ReadonlyArray<EnvironmentThreadShell | null> = NO_SHELLS;
  return Atom.make((get) => {
    const next = threadIds.map((threadId) =>
      get(environmentThreadShells.quietThreadShellAtom({ environmentId, threadId })),
    );
    if (
      next.length === previous.length &&
      next.every((shell, index) => shell === previous[index])
    ) {
      return previous;
    }
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`mobile-room-member-shells:${key}`));
});
const NO_SHELLS_ATOM = Atom.make(NO_SHELLS).pipe(Atom.withLabel("mobile-room-member-shells:none"));

/** The members' thread shells, by member order; they change with status, not with streaming. */
export function useRoomMemberShells(
  environmentId: EnvironmentId,
  threadIds: ReadonlyArray<ThreadId>,
): ReadonlyArray<EnvironmentThreadShell | null> {
  return useAtomValue(
    threadIds.length === 0
      ? NO_SHELLS_ATOM
      : memberShellsAtom(roomKey(environmentId, ...threadIds)),
  );
}

const runReplyAtom = Atom.family((key: string) => {
  const [environmentId, threadId, runId] = key.split("\n") as [EnvironmentId, ThreadId, RunId];
  return Atom.make((get): string | null => {
    const items =
      projectionOf(get(environmentThreads.stateAtom(environmentId, threadId)))?.visibleTurnItems ??
      [];
    for (let index = items.length - 1; index >= 0; index--) {
      const { item } = items[index]!;
      if (item.runId === runId && item.type === "assistant_message" && item.text.length > 0) {
        return item.text;
      }
    }
    return null;
  }).pipe(Atom.withLabel(`mobile-room-run-reply:${key}`));
});

/** A finished run's last message: the member's reply to the user. */
export function useRoomRunReply(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  runId: RunId,
): string | null {
  return useAtomValue(runReplyAtom(roomKey(environmentId, threadId, runId)));
}

const draftAtom = Atom.family((key: string) =>
  Atom.make("").pipe(Atom.keepAlive, Atom.withLabel(`mobile-room-draft:${key}`)),
);

/** What the user is writing to a room; it outlives the screen, so the members sheet can add to it. */
export function roomDraftAtom(environmentId: EnvironmentId, roomId: TaskGroupId) {
  return draftAtom(roomKey(environmentId, roomId));
}
