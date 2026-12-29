import type { EnvironmentId, TaskGroupId } from "@t3tools/contracts/baseSchemas";
import type { RoomDelivery, RoomHistoryResult, RoomMember, RoomMessage, RoomNotice, RoomState, RoomStreamItem, RoomWake } from "@t3tools/contracts/room";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Stream from "effect/Stream";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** A room as its view holds it: the live stream folded, plus older pages the user loaded. */
export interface RoomViewState {
  readonly state: RoomState;
  readonly notice: RoomNotice;
  readonly members: ReadonlyArray<RoomMember>;
  /** By seq, oldest first. */
  readonly messages: ReadonlyArray<RoomMessage>;
  readonly wakes: ReadonlyArray<RoomWake>;
  readonly deliveries: ReadonlyArray<RoomDelivery>;
  readonly hasEarlier: boolean;
}

/** Pausing holds pending wakes, but members already answering the room can still be stopped. */
export function hasStoppableRoomWork(room: RoomViewState): boolean {
  if (room.state.status !== "open") return false;
  const currentMember = (work: RoomWake | RoomDelivery) =>
    room.members.some(
      (member) => member.threadId === work.threadId && member.generation === work.generation,
    );
  return (
    room.deliveries.some(
      (delivery) =>
        (delivery.status === "claimed" ||
          delivery.status === "sent" ||
          delivery.status === "consumed") &&
        currentMember(delivery),
    ) ||
    (room.state.pausedAt === null &&
      room.wakes.some((wake) => wake.status === "reserved" && currentMember(wake)))
  );
}

const wakeKey = (wake: Pick<RoomWake, "seq" | "threadId" | "generation">) =>
  `${wake.seq}:${wake.threadId}:${wake.generation}`;

function upsertBy<A>(
  current: ReadonlyArray<A>,
  incoming: ReadonlyArray<A>,
  key: (value: A) => string,
): ReadonlyArray<A> {
  if (incoming.length === 0) return current;
  const byKey = new Map(current.map((value) => [key(value), value] as const));
  for (const value of incoming) byKey.set(key(value), value);
  return [...byKey.values()];
}

/** Messages by seq; a later copy of a seq replaces the earlier one. */
function mergeRoomMessages(
  current: ReadonlyArray<RoomMessage>,
  incoming: ReadonlyArray<RoomMessage>,
): ReadonlyArray<RoomMessage> {
  if (incoming.length === 0) return current;
  const last = current.at(-1);
  if (incoming.length === 1 && (last === undefined || incoming[0]!.seq > last.seq)) {
    return [...current, incoming[0]!];
  }
  const bySeq = new Map(current.map((message) => [message.seq, message] as const));
  for (const message of incoming) bySeq.set(message.seq, message);
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq);
}

/**
 * Folds one stream item. A snapshot replaces the room's state but keeps messages already held
 * from before its page, so a reconnect does not drop history the user scrolled back to.
 */
export function reduceRoomStream(
  current: RoomViewState | null,
  item: RoomStreamItem,
): RoomViewState | null {
  if (item.type === "snapshot") {
    const { snapshot } = item;
    const firstSeq = snapshot.messages[0]?.seq ?? snapshot.state.lastSeq + 1;
    const kept = (current?.messages ?? []).filter((message) => message.seq < firstSeq);
    return {
      state: snapshot.state,
      notice: snapshot.notice,
      members: snapshot.members,
      messages: mergeRoomMessages(kept, snapshot.messages),
      wakes: upsertBy(current?.wakes ?? [], snapshot.wakes, wakeKey),
      deliveries: upsertBy(current?.deliveries ?? [], snapshot.deliveries, (d) => d.id),
      hasEarlier: kept.length > 0 ? (current?.hasEarlier ?? false) : snapshot.hasEarlier,
    };
  }
  if (current === null) return null;
  switch (item.type) {
    case "message":
      return { ...current, messages: mergeRoomMessages(current.messages, [item.message]) };
    case "state":
      return { ...current, state: item.state };
    case "notice":
      return item.notice.revision < current.notice.revision
        ? current
        : { ...current, notice: item.notice };
    case "members":
      return { ...current, members: item.members };
    case "wakes":
      return { ...current, wakes: upsertBy(current.wakes, item.wakes, wakeKey) };
    case "deliveries":
      return {
        ...current,
        deliveries: upsertBy(current.deliveries, item.deliveries, (delivery) => delivery.id),
      };
  }
}

/** Adds an older page the user loaded. */
export function mergeRoomHistory(current: RoomViewState, page: RoomHistoryResult): RoomViewState {
  return {
    ...current,
    messages: mergeRoomMessages(current.messages, page.messages),
    wakes: upsertBy(current.wakes, page.wakes, wakeKey),
    deliveries: upsertBy(current.deliveries, page.deliveries, (delivery) => delivery.id),
    hasEarlier: page.hasEarlier,
  };
}

export function createRoomEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial" as const,
    key: ({
      environmentId,
      input,
    }: {
      environmentId: EnvironmentId;
      input: { readonly roomId: TaskGroupId };
    }) => JSON.stringify([environmentId, input.roomId]),
  };
  const command = <Tag extends Parameters<typeof createEnvironmentRpcCommand>[1]["tag"]>(
    label: string,
    tag: Tag,
  ) => ({ label: `environment-data:commands:room:${label}`, tag, scheduler, concurrency });
  return {
    /** The live room, folded from `room.subscribe`; it resubscribes after a reconnect. */
    room: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:room",
      tag: WS_METHODS.roomSubscribe,
      transform: (stream) =>
        stream.pipe(
          Stream.scan((): RoomViewState | null => null, reduceRoomStream),
          Stream.filter((state): state is RoomViewState => state !== null),
        ),
    }),
    open: createEnvironmentRpcCommand(runtime, command("open", WS_METHODS.roomOpen)),
    close: createEnvironmentRpcCommand(runtime, command("close", WS_METHODS.roomClose)),
    post: createEnvironmentRpcCommand(runtime, command("post", WS_METHODS.roomPost)),
    control: createEnvironmentRpcCommand(runtime, command("control", WS_METHODS.roomControl)),
    updateMember: createEnvironmentRpcCommand(
      runtime,
      command("update-member", WS_METHODS.roomUpdateMember),
    ),
    markRead: createEnvironmentRpcCommand(runtime, command("mark-read", WS_METHODS.roomMarkRead)),
    setNotice: createEnvironmentRpcCommand(
      runtime,
      command("set-notice", WS_METHODS.roomSetNotice),
    ),
    history: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:room:history",
      tag: WS_METHODS.roomHistory,
    }),
    getMessage: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:room:get-message",
      tag: WS_METHODS.roomGetMessage,
    }),
  };
}
