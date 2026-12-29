import { describe, expect, it } from "@effect/vitest";
import { MessageId, RunId, TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type RoomDelivery, RoomDeliveryId, type RoomMessage, RoomMessageId, type RoomState, type RoomWake } from "@t3tools/contracts/room";
import * as DateTime from "effect/DateTime";

import {
  buildRoomTimeline,
  roomRequestRecipients,
  type RoomTimelineEntry,
} from "./roomTimeline.ts";
import { hasStoppableRoomWork, reduceRoomStream, type RoomViewState } from "./rooms.ts";

const roomId = TaskGroupId.make("room");
const codex = ThreadId.make("thread-codex");
const claude = ThreadId.make("thread-claude");
const gemini = ThreadId.make("thread-gemini");
const at = (minute: number) => `2026-11-30T00:${String(minute).padStart(2, "0")}:00.000Z`;

const message = (seq: number, fields: Partial<RoomMessage> = {}): RoomMessage => ({
  id: RoomMessageId.make(`m${seq}`),
  roomId,
  seq,
  author: { type: "user" },
  kind: "notify",
  replyTo: null,
  mentions: [],
  text: `message ${seq}`,
  sourceRunId: null,
  batchSeq: 1,
  createdAt: at(seq),
  ...fields,
});
const state: RoomState = {
  roomId,
  status: "open",
  version: 1,
  lastSeq: 10,
  pausedAt: null,
  pauseReason: null,
  budgetPerBatch: 8,
  readSeq: 0,
  batch: null,
};
const members = [
  {
    threadId: codex,
    generation: 1,
    handle: "codex",
    displayName: null,
    mutedAt: null,
    joinedSeq: 0,
    deliveredSeq: 0,
    joinedAt: at(0),
  },
  {
    threadId: claude,
    generation: 1,
    handle: "claude",
    displayName: null,
    mutedAt: null,
    joinedSeq: 0,
    deliveredSeq: 0,
    joinedAt: at(0),
  },
];
const wake = (seq: number, threadId: ThreadId, fields: Partial<RoomWake> = {}): RoomWake => ({
  seq,
  threadId,
  generation: 1,
  status: "reserved",
  reason: null,
  deliveryId: null,
  batchSeq: 1,
  ...fields,
});
const delivery = (
  id: string,
  status: RoomDelivery["status"],
  fields: Partial<RoomDelivery> = {},
): RoomDelivery => ({
  id: RoomDeliveryId.make(id),
  threadId: codex,
  generation: 1,
  status,
  mode: "start",
  targetRunId: null,
  messageId: MessageId.make(`message:room:${id}`),
  fromSeq: 1,
  throughSeq: 3,
  createdAt: at(3),
  updatedAt: at(3),
  ...fields,
});
const notice = { text: "", revision: 0, updatedAt: null };
const view = (fields: Partial<RoomViewState>): RoomViewState => ({
  state,
  notice,
  members,
  messages: [],
  wakes: [],
  deliveries: [],
  hasEarlier: false,
  ...fields,
});

const run = (
  id: string,
  minute: number,
  userMessageId: string,
  status: OrchestrationV2Run["status"] = "completed",
): OrchestrationV2Run => {
  const instance = ProviderInstanceId.make("codex");
  return {
    id: RunId.make(id),
    threadId: codex,
    ordinal: minute,
    providerInstanceId: instance,
    modelSelection: { instanceId: instance, model: "gpt" },
    providerThreadId: null,
    userMessageId: MessageId.make(userMessageId),
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: DateTime.makeUnsafe(at(minute)),
    startedAt: DateTime.makeUnsafe(at(minute)),
    completedAt: DateTime.makeUnsafe(at(minute + 1)),
    checkpointId: null,
    contextHandoffId: null,
  };
};

describe("reduceRoomStream", () => {
  it("keeps older pages across a reconnect's snapshot and upserts what streams after it", () => {
    const loaded = view({ messages: [message(1), message(2), message(3)], hasEarlier: false });
    const reconnected = reduceRoomStream(loaded, {
      type: "snapshot",
      snapshot: {
        state,
        notice,
        members,
        wakes: [wake(3, codex)],
        deliveries: [],
        messages: [message(3, { text: "fresh" }), message(4)],
        hasEarlier: true,
      },
    })!;
    expect(reconnected.messages.map((m) => [m.seq, m.text])).toEqual([
      [1, "message 1"],
      [2, "message 2"],
      [3, "fresh"],
      [4, "message 4"],
    ]);
    expect(reconnected.hasEarlier).toBe(false);
    const updated = reduceRoomStream(reconnected, {
      type: "wakes",
      wakes: [wake(3, codex, { status: "delivered" })],
    })!;
    expect(updated.wakes).toEqual([wake(3, codex, { status: "delivered" })]);
    expect(reduceRoomStream(null, { type: "message", message: message(5) })).toBeNull();
  });

  it("takes a newer notice and ignores one older than it holds", () => {
    const current = view({ notice: { text: "v2", revision: 2, updatedAt: at(2) } });
    const older = { text: "v1", revision: 1, updatedAt: at(1) };
    expect(reduceRoomStream(current, { type: "notice", notice: older })!.notice.text).toBe("v2");
    const newer = { text: "v3", revision: 3, updatedAt: at(3) };
    expect(reduceRoomStream(current, { type: "notice", notice: newer })!.notice).toEqual(newer);
  });
});

it("keeps stop available for turns still running after pause, but not for held work or former members", () => {
  const pending = view({ wakes: [wake(1, codex)] });
  expect(hasStoppableRoomWork(pending)).toBe(true);
  const paused = { ...pending, state: { ...state, pausedAt: at(4), pauseReason: "user" as const } };
  expect(hasStoppableRoomWork(paused)).toBe(false);
  const active = { ...paused, deliveries: [delivery("d1", "consumed")] };
  expect(hasStoppableRoomWork(active)).toBe(true);
  expect(
    hasStoppableRoomWork({
      ...active,
      members: members.map((member) => ({ ...member, generation: 2 })),
    }),
  ).toBe(false);
  expect(hasStoppableRoomWork({ ...active, deliveries: [delivery("d1", "finished")] })).toBe(false);
});

describe("roomRequestRecipients", () => {
  it("follows each woken member from waiting to an answer or an unanswered end", () => {
    const request = message(3, {
      author: { type: "agent", threadId: gemini, generation: 1, handle: "gemini", model: null },
      kind: "request",
      mentions: ["codex", "claude"],
    });
    const room = view({
      messages: [request],
      wakes: [
        wake(3, codex, { status: "delivered", deliveryId: RoomDeliveryId.make("d1") }),
        wake(3, claude, { status: "blocked" }),
      ],
      deliveries: [delivery("d1", "finished")],
    });
    expect(roomRequestRecipients(request, room)).toEqual([
      { threadId: codex, handle: "codex", state: "ended", member: true, reminded: false },
      { threadId: claude, handle: "claude", state: "blocked", member: true, reminded: false },
    ]);
    const answered = {
      ...room,
      messages: [
        request,
        message(4, {
          author: { type: "agent", threadId: codex, generation: 1, handle: "codex", model: null },
          replyTo: 3,
        }),
      ],
    };
    expect(roomRequestRecipients(request, answered)[0]?.state).toBe("replied");
    const working = { ...room, deliveries: [delivery("d1", "consumed")] };
    expect(roomRequestRecipients(request, working)[0]?.state).toBe("working");
  });

  it("follows the user's message through the run it started, never as replied or ended", () => {
    const asked = message(3, { kind: "request", mentions: ["codex"] });
    const delivered = wake(3, codex, {
      status: "delivered",
      deliveryId: RoomDeliveryId.make("d1"),
    });
    const room = view({
      messages: [
        asked,
        message(4, {
          author: { type: "agent", threadId: codex, generation: 1, handle: "codex", model: null },
          replyTo: 3,
        }),
      ],
      wakes: [delivered],
      deliveries: [delivery("d1", "finished")],
    });
    const stateWith = (status: OrchestrationV2Run["status"]) =>
      roomRequestRecipients(asked, room, [
        { threadId: codex, runs: [run("r1", 3, "message:room:d1", status)] },
      ])[0]?.state;
    expect(stateWith("completed")).toBe("done");
    expect(stateWith("interrupted")).toBe("interrupted");
    expect(stateWith("failed")).toBe("failed");
    expect(stateWith("running")).toBe("working");
    // A restart continues the run; its outcome is the message's.
    const restarted = {
      ...run("r2", 4, "user:restart", "completed"),
      restartContinuationOfRunId: RunId.make("r1"),
    };
    expect(
      roomRequestRecipients(asked, room, [
        { threadId: codex, runs: [run("r1", 3, "message:room:d1", "interrupted"), restarted] },
      ])[0]?.state,
    ).toBe("done");
    expect(roomRequestRecipients(asked, room)[0]?.state).toBe("done");
  });

  it("ends a member's notify with the run it started, not as unanswered", () => {
    const notice = message(3, {
      author: { type: "agent", threadId: gemini, generation: 1, handle: "gemini", model: null },
      kind: "notify",
      mentions: ["codex"],
    });
    const room = view({
      messages: [notice],
      wakes: [wake(3, codex, { status: "delivered", deliveryId: RoomDeliveryId.make("d1") })],
      deliveries: [delivery("d1", "finished")],
    });
    const runs = [{ threadId: codex, runs: [run("r1", 3, "message:room:d1", "completed")] }];
    expect(roomRequestRecipients(notice, room, runs)[0]?.state).toBe("done");
  });

  it("follows a message steered into a running turn through that turn", () => {
    const asked = message(3, { kind: "request", mentions: ["codex"] });
    const steered = wake(3, codex, { deliveryId: RoomDeliveryId.make("d2") });
    const steer = delivery("d2", "sent", { mode: "steer", targetRunId: RunId.make("r1") });
    const room = view({ messages: [asked], wakes: [steered], deliveries: [steer] });
    const runs = (status: OrchestrationV2Run["status"]) => [
      { threadId: codex, runs: [run("r1", 2, "message:room:d1", status)] },
    ];
    expect(roomRequestRecipients(asked, room, runs("running"))[0]?.state).toBe("working");
    const finished = {
      ...room,
      wakes: [{ ...steered, status: "delivered" as const }],
      deliveries: [{ ...steer, status: "finished" as const }],
    };
    expect(roomRequestRecipients(asked, finished, runs("completed"))[0]?.state).toBe("done");
    // Unread when the turn ended: back to waiting for the next delivery.
    const unread = { ...room, wakes: [wake(3, codex)], deliveries: [] };
    expect(roomRequestRecipients(asked, unread, runs("completed"))[0]?.state).toBe("waiting");
  });

  it("names a member that left by the handle it last went by", () => {
    const request = message(3, { kind: "request", mentions: ["codex"] });
    const room = view({
      members: [],
      messages: [
        request,
        message(4, {
          author: { type: "system" },
          systemKind: "member-left",
          systemArgs: { handle: "codex", threadId: codex },
        }),
      ],
      wakes: [wake(3, codex, { status: "released" })],
    });
    expect(roomRequestRecipients(request, room)).toEqual([
      { threadId: codex, handle: "codex", state: "dropped", member: false, reminded: false },
    ]);
  });
});

describe("buildRoomTimeline", () => {
  it("places each run where it started, tells room runs from private ones, and links its posts", () => {
    const room = view({
      messages: [
        message(2),
        message(5, {
          author: { type: "agent", threadId: codex, generation: 1, handle: "codex", model: null },
          sourceRunId: RunId.make("r-room"),
        }),
        message(8),
      ],
      deliveries: [delivery("d1", "finished")],
    });
    const timeline = buildRoomTimeline({
      room,
      memberRuns: [
        {
          threadId: codex,
          handle: "codex",
          joinedAt: at(1),
          runs: [
            run("r-before", 0, "user:old"),
            run("r-room", 3, "message:room:d1"),
            run("r-private", 6, "user:private"),
          ],
        },
      ],
    });
    expect(timeline.map(describeEntry)).toEqual(["#2", "r-room #5", "r-private (private)", "#8"]);
  });

  it("keeps a member's posts with its run when another member's run starts in between", () => {
    const room = view({
      messages: [
        message(2),
        message(6, {
          author: { type: "agent", threadId: codex, generation: 1, handle: "codex", model: null },
          sourceRunId: RunId.make("r-codex"),
        }),
        message(8, {
          author: { type: "agent", threadId: claude, generation: 1, handle: "claude", model: null },
          sourceRunId: RunId.make("r-claude"),
        }),
        message(9),
      ],
    });
    const timeline = buildRoomTimeline({
      room,
      memberRuns: [
        { threadId: codex, handle: "codex", joinedAt: at(1), runs: [run("r-codex", 3, "a")] },
        { threadId: claude, handle: "claude", joinedAt: at(1), runs: [run("r-claude", 4, "b")] },
      ],
    });
    expect(timeline.map(describeEntry)).toEqual([
      "#2",
      "r-codex (private) #6",
      "r-claude (private) #8",
      "#9",
    ]);
  });

  it("folds joins, leaves and notice changes in a row into one entry, and leaves a lone one", () => {
    const system = (seq: number, systemKind: RoomMessage["systemKind"]) =>
      message(seq, { author: { type: "system" }, kind: "system", systemKind, batchSeq: null });
    const room = view({
      messages: [
        system(1, "member-joined"),
        system(2, "member-joined"),
        system(3, "notice-changed"),
        message(4),
        system(5, "notice-changed"),
        message(6),
        system(7, "member-left"),
        system(8, "wake-blocked"),
        system(9, "notice-changed"),
      ],
    });
    expect(buildRoomTimeline({ room, memberRuns: [] }).map(describeEntry)).toEqual([
      "#1 #2 #3",
      "#4",
      "#5",
      "#6",
      "#7",
      "#8",
      "#9",
    ]);
  });
});

function describeEntry(entry: RoomTimelineEntry): string {
  switch (entry.type) {
    case "message":
      return `#${entry.message.seq}`;
    case "system-group":
      return entry.messages.map((item) => `#${item.message.seq}`).join(" ");
    case "run":
      return `${entry.run.id}${entry.forRoom ? "" : " (private)"}${entry.posts.map((post) => ` #${post.message.seq}`).join("")}`;
  }
}
