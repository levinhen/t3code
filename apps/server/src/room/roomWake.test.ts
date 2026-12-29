import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";

import { assignWakeBudget, postBatchSeq, wakeRecipients, type WakeMember } from "./roomWake.ts";

const claude = ThreadId.make("thread-claude");
const codex = ThreadId.make("thread-codex");
const gemini = ThreadId.make("thread-gemini");
const grok = ThreadId.make("thread-grok");
const members: ReadonlyArray<WakeMember> = [
  { threadId: claude, generation: 1, handle: "claude", muted: false, settled: false },
  { threadId: codex, generation: 1, handle: "codex", muted: false, settled: false },
  { threadId: gemini, generation: 2, handle: "gemini", muted: true, settled: false },
  { threadId: grok, generation: 1, handle: "grok", muted: false, settled: true },
];
const request = (seq: number, authorThreadId: ThreadId | null, batchSeq = 1) => ({
  seq,
  kind: "request" as const,
  authorThreadId,
  batchSeq,
});

const woken = (result: ReturnType<typeof wakeRecipients>) =>
  result.type === "ok" ? result.recipients.map((member) => member.handle) : result.problem;

describe("wakeRecipients", () => {
  it.each([
    {
      name: "a user's request with no mentions wakes every member not muted or settled",
      post: { author: { type: "user" }, kind: "request", mentions: [], replyTo: null },
      expected: ["claude", "codex"],
    },
    {
      name: "a user's request wakes only whom it mentions, muted or settled or not",
      post: {
        author: { type: "user" },
        kind: "request",
        mentions: ["gemini", "grok"],
        replyTo: null,
      },
      expected: ["gemini", "grok"],
    },
    {
      name: "a member's notify wakes whom it mentions, passing a settled member by",
      post: {
        author: { type: "agent", threadId: claude },
        kind: "notify",
        mentions: ["codex", "grok"],
        replyTo: null,
      },
      expected: ["codex"],
    },
    {
      name: "a member's notify that mentions no one wakes no one",
      post: {
        author: { type: "agent", threadId: claude },
        kind: "notify",
        mentions: [],
        replyTo: null,
      },
      expected: [],
    },
    {
      name: "a member's request still reaches a settled member, to wait for the user",
      post: {
        author: { type: "agent", threadId: claude },
        kind: "request",
        mentions: ["grok"],
        replyTo: null,
      },
      expected: ["grok"],
    },
    {
      name: "a user's reply to a member's notify wakes only that member",
      post: {
        author: { type: "user" },
        kind: "request",
        mentions: [],
        replyTo: { seq: 5, kind: "notify", authorThreadId: codex, batchSeq: 1 },
      },
      expected: ["codex"],
    },
    {
      name: "a user's reply to a member who left wakes every unmuted member",
      post: {
        author: { type: "user" },
        kind: "request",
        mentions: [],
        replyTo: request(5, ThreadId.make("thread-gone")),
      },
      expected: ["claude", "codex"],
    },
    {
      name: "a user's post wakes even if a caller marks it notify",
      post: { author: { type: "user" }, kind: "notify", mentions: ["codex"], replyTo: null },
      expected: ["codex"],
    },
    {
      name: "@all from a member wakes the other unmuted members",
      post: {
        author: { type: "agent", threadId: claude },
        kind: "request",
        mentions: "all",
        replyTo: null,
      },
      expected: ["codex"],
    },
    {
      name: "a member never wakes itself",
      post: {
        author: { type: "agent", threadId: claude },
        kind: "request",
        mentions: ["claude", "codex"],
        replyTo: null,
      },
      expected: ["codex"],
    },
    {
      name: "a reply wakes the request's author without mentioning it",
      post: {
        author: { type: "agent", threadId: codex },
        kind: "notify",
        mentions: [],
        replyTo: request(4, claude),
      },
      expected: ["claude"],
    },
    {
      name: "a reply that asks again also wakes whom it mentions",
      post: {
        author: { type: "agent", threadId: codex },
        kind: "request",
        mentions: ["gemini"],
        replyTo: request(4, claude),
      },
      expected: ["gemini", "claude"],
    },
    {
      name: "a reply to the user's request wakes no run",
      post: {
        author: { type: "agent", threadId: codex },
        kind: "notify",
        mentions: [],
        replyTo: request(3, null),
      },
      expected: [],
    },
  ] as const)("$name", ({ post, expected }) => {
    expect(woken(wakeRecipients(post, members))).toEqual(expected);
  });

  it.each([
    {
      name: "an unknown handle",
      post: {
        author: { type: "agent", threadId: claude },
        kind: "request",
        mentions: ["bard"],
        replyTo: null,
      },
      problem: "No member has the handle @bard. Members: @codex, @gemini, @grok.",
    },
    {
      name: "a member's request that asks no one",
      post: {
        author: { type: "agent", threadId: claude },
        kind: "request",
        mentions: [],
        replyTo: null,
      },
      problem:
        "A request asks someone: start its text with the @handles of the members it asks, or answer a request with replyTo.",
    },
    {
      name: "a member's reply to something that is not a request",
      post: {
        author: { type: "agent", threadId: codex },
        kind: "notify",
        mentions: [],
        replyTo: { seq: 5, kind: "notify", authorThreadId: claude, batchSeq: 1 },
      },
      problem: "#5 is not a request. Use replyTo only to answer a request.",
    },
  ] as const)("refuses $name", ({ post, problem }) => {
    expect(wakeRecipients(post, members)).toEqual({ type: "invalid", problem });
  });
});

describe("assignWakeBudget", () => {
  it("spends one unit per woken member and holds the rest", () => {
    expect(assignWakeBudget("agent", 3, { granted: 8, used: 6 })).toEqual({
      statuses: ["reserved", "reserved", "held"],
      used: 8,
    });
  });

  it("never spends or holds for the user", () => {
    expect(assignWakeBudget("user", 2, { granted: 0, used: 0 })).toEqual({
      statuses: ["reserved", "reserved"],
      used: 0,
    });
  });
});

describe("postBatchSeq", () => {
  it("bills a late reply to its request's batch, not the newest one", () => {
    expect(
      postBatchSeq(
        { author: { type: "agent", threadId: codex }, replyTo: request(4, claude, 3) },
        9,
      ),
    ).toBe(3);
    expect(postBatchSeq({ author: { type: "agent", threadId: codex }, replyTo: null }, 9)).toBe(9);
  });
});
