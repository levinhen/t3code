import { describe, expect, it } from "@effect/vitest";
import { type RoomMessage, RoomMessageId, TaskGroupId, ThreadId } from "@t3tools/contracts";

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
  model: "Showcase",
  workspace: "project checkout",
  sharesCheckoutWith: [],
  writer: true,
});
const goal = message(1, "user", { mentions: ["claude"] });
const digest = (
  you: "claude" | "codex",
  triggers: ReadonlyArray<RoomMessage>,
  earlier: ReadonlyArray<RoomMessage> = [],
) => {
  const input: DigestInput = {
    roomTitle: "Room",
    you: { threadId: you === "claude" ? claude : codex, handle: you },
    roster: [roster(claude, "claude"), roster(codex, "codex")],
    goal,
    triggers,
    visible: [goal, ...earlier, ...triggers],
    deliveredSeq: 0,
    reprime: false,
  };
  return buildRoomDigest(input);
};

describe("roomMemberAction", () => {
  it("passes the goal to another member, reviews a request and revises after the reply", () => {
    expect(roomMemberAction(digest("claude", [goal]))?.post).toEqual({
      kind: "request",
      mentions: ["codex"],
      text: "@codex I drafted a first pass for #1. Could you review it?",
    });
    const ask = message(2, "claude", { mentions: ["codex"] });
    expect(roomMemberAction(digest("codex", [ask]))?.post).toMatchObject({
      kind: "notify",
      replyTo: 2,
    });
    const reply = message(3, "codex", { kind: "notify", replyTo: 2 });
    expect(roomMemberAction(digest("claude", [reply], [ask]))?.post).toEqual({
      kind: "notify",
      replyTo: 1,
      text: "Revised after @codex's note in #3. Done.",
    });
  });

  it("folds in a later message from the user", () => {
    const interjection = message(4, "user", { mentions: ["codex"] });
    expect(roomMemberAction(digest("codex", [interjection]))?.post).toEqual({
      kind: "notify",
      replyTo: 4,
      text: "Folded #4 into my draft.",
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
