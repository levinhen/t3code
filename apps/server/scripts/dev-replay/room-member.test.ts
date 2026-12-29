import { describe, expect, it } from "@effect/vitest";
import { TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type RoomMessage, RoomMessageId } from "@t3tools/contracts/room";

import { buildRoomDigest, type DigestInput } from "../../src/room/roomDigest.ts";
import { roomMemberAction, t3McpServerOf } from "./room-member.ts";

const claude = ThreadId.make("thread-claude");
const codex = ThreadId.make("thread-codex");
const message = (
  seq: number,
  author: "user" | "claude" | "codex",
  fields: Partial<RoomMessage> = {},
): RoomMessage => ({
  id: RoomMessageId.make(`m${seq}`),
  roomId: TaskGroupId.make("room"),
  seq,
  author:
    author === "user"
      ? { type: "user" }
      : {
          type: "agent",
          threadId: author === "claude" ? claude : codex,
          generation: 1,
          handle: author,
          model: null,
        },
  kind: "request",
  replyTo: null,
  mentions: [],
  text: `message ${seq}`,
  sourceRunId: null,
  batchSeq: 1,
  createdAt: "2026-11-30T00:00:00.000Z",
  ...fields,
});
const roster = (threadId: ThreadId, handle: string) => ({
  threadId,
  handle,
  displayName: null,
  model: "Showcase",
  workspace: "project checkout",
  writer: true,
});
const task = message(1, "user", { mentions: ["claude"], text: "@claude Draft the intro." });
const digest = (
  you: "claude" | "codex",
  triggers: ReadonlyArray<RoomMessage>,
  earlier: ReadonlyArray<RoomMessage> = [],
) => {
  const input: DigestInput = {
    roomTitle: "Room",
    you: { threadId: you === "claude" ? claude : codex, handle: you },
    roster: [roster(claude, "claude"), roster(codex, "codex")],
    notice: { text: "Draft the intro.", revision: 1 },
    triggers,
    visible: [task, ...earlier, ...triggers],
    deliveredSeq: 0,
    reprime: false,
  };
  return buildRoomDigest(input);
};

describe("roomMemberAction", () => {
  it("records the plan and asks another member about the task, answers a request, and tells the user the revision", () => {
    const toAlpha = roomMemberAction(digest("claude", [task]));
    expect(toAlpha?.calls).toEqual([
      {
        tool: "room_set_notice",
        args: {
          text: "Task from #1. @claude drafts; @codex reviews the draft.",
          expectedRevision: 1,
        },
      },
      {
        tool: "room_post",
        args: {
          kind: "request",
          text: "@codex I drafted a first pass for #1. Could you review it?",
        },
      },
    ]);
    const ask = message(2, "claude", { mentions: ["codex"] });
    expect(roomMemberAction(digest("codex", [ask]))?.calls).toMatchObject([
      { tool: "room_post", args: { kind: "notify", replyTo: 2 } },
    ]);
    const reply = message(3, "codex", { kind: "notify", replyTo: 2 });
    expect(roomMemberAction(digest("claude", [reply], [ask]))).toMatchObject({
      calls: [],
      message: "Revised the draft after @codex's note in #3. It is ready.",
    });
  });

  it("answers a later message from the user in its final message", () => {
    const interjection = message(4, "user", { mentions: ["codex"] });
    expect(roomMemberAction(digest("codex", [interjection]))).toMatchObject({
      calls: [],
      message: "Folded #4 into my draft.",
    });
  });

  it("ignores prompts that are not room deliveries", () => {
    expect(roomMemberAction("go")).toBeNull();
  });
});

it("finds T3's MCP server in the stdio bridge entry", () => {
  expect(
    t3McpServerOf([
      {
        name: "t3-code",
        command: "node",
        args: [],
        env: [
          { name: "T3_ACP_MCP_ENDPOINT", value: "http://127.0.0.1:1/mcp" },
          { name: "T3_ACP_MCP_AUTHORIZATION", value: "Bearer token" },
        ],
      },
    ]),
  ).toEqual({ endpoint: "http://127.0.0.1:1/mcp", authorization: "Bearer token" });
});
