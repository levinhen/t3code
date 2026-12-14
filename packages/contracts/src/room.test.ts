import * as Schema from "effect/Schema";
import { describe, expect, it } from "@effect/vitest";

import { MessageId, RunId, TaskGroupId, ThreadId } from "./baseSchemas.ts";
import {
  RoomDeliveryId,
  RoomHandle,
  roomDeliveryIdOfMessage,
  roomDeliveryMessageId,
  roomLeadingMentions,
  ROOM_NOTICE_MAX_BYTES,
  roomNoticeBytes,
  roomNoticeSeed,
  roomRunOwner,
} from "./room.ts";

const isHandle = Schema.is(RoomHandle);

describe("RoomHandle", () => {
  it.each(["claude", "codex-2", "gpt5"])("accepts %s", (handle) => {
    expect(isHandle(handle)).toBe(true);
  });

  it.each(["all", "user", "Claude", "-codex", "has space", "a".repeat(25)])(
    "refuses %s",
    (handle) => {
      expect(isHandle(handle)).toBe(false);
    },
  );
});

it("finds the delivery behind a member thread's room message", () => {
  const id = RoomDeliveryId.make("d1");
  expect(roomDeliveryIdOfMessage(roomDeliveryMessageId(id))).toBe(id);
  expect(roomDeliveryIdOfMessage("message:mcp:x")).toBeNull();
});

const thread = ThreadId.make("thread-a");
const delivery = (id: string, roomId: string) => ({
  id: RoomDeliveryId.make(id),
  roomId: TaskGroupId.make(roomId),
  threadId: thread,
  generation: 1,
  messageId: MessageId.make(`message:room:${id}`),
});
const run = (id: string, userMessageId: string, fields: object = {}) => ({
  id: RunId.make(id),
  userMessageId: MessageId.make(userMessageId),
  ...fields,
});

describe("roomLeadingMentions", () => {
  it.each([
    ["@codex review this", ["codex"], "review this"],
    ["  @codex @claude, please look", ["codex", "claude"], "please look"],
    ["@Codex、@claude-2：看一下", ["codex", "claude-2"], "看一下"],
    ["@codex你看一下", ["codex"], "你看一下"],
    ["@codex @codex twice", ["codex"], "twice"],
    ["@all @codex everyone", "all", "everyone"],
    ["@codex", ["codex"], ""],
  ] as const)("%s asks %j", (text, mentions, body) => {
    const parsed = roomLeadingMentions(text);
    expect(parsed.mentions).toEqual(mentions);
    expect(text.slice(parsed.bodyStart)).toBe(body);
  });

  it.each(["Thanks to @codex for the review", "**@codex** look", "email me at a@b.dev", ""])(
    "%j asks no one",
    (text) => {
      expect(roomLeadingMentions(text)).toEqual({ mentions: [], bodyStart: 0 });
    },
  );
});

describe("roomRunOwner", () => {
  const runs = [
    run("r1", "message:room:d1"),
    run("r2", "continue-r1", { restartContinuationOfRunId: RunId.make("r1") }),
    run("r3", "continue-r2", { usageLimitContinuationOfRunId: RunId.make("r2") }),
    run("r4", "user-typed"),
    run("r5", "manual", { manualContinuationOfRunId: RunId.make("r1") }),
    run("r6", "message:room:d2"),
  ];
  const deliveries = [delivery("d1", "room-a"), delivery("d2", "room-b")];

  it("follows automatic continuations back to the delivery that started them", () => {
    expect(roomRunOwner(runs, deliveries, RunId.make("r3"))).toEqual({
      roomId: "room-a",
      threadId: thread,
      generation: 1,
      deliveryId: "d1",
    });
  });

  it("keeps a run with the room that sent it after the member moves rooms", () => {
    expect(roomRunOwner(runs, deliveries, RunId.make("r6"))?.roomId).toBe("room-b");
  });

  it("gives private turns and manual continuations no room", () => {
    expect(roomRunOwner(runs, deliveries, RunId.make("r4"))).toBeNull();
    expect(roomRunOwner(runs, deliveries, RunId.make("r5"))).toBeNull();
  });
});

it("seeds a notice from a first message cut to whole characters within the byte cap", () => {
  const seed = roomNoticeSeed(`@claude ${"模型切换".repeat(1_000)}`);
  expect(seed.startsWith("模型切换")).toBe(true);
  expect(roomNoticeBytes(seed)).toBeLessThanOrEqual(ROOM_NOTICE_MAX_BYTES);
  expect(roomNoticeBytes(seed)).toBeGreaterThan(ROOM_NOTICE_MAX_BYTES - 3);
  expect(seed).not.toContain("\uFFFD");
  expect(roomNoticeSeed("@codex Ship Friday.")).toBe("Ship Friday.");
});
