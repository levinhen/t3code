import { TaskGroupId } from "@t3tools/contracts/baseSchemas";
import { type RoomMessage, RoomMessageId } from "@t3tools/contracts/room";
import { describe, expect, it } from "vite-plus/test";

import {
  composerAudience,
  mentionQueryAt,
  roomSystemGroupText,
  roomTitlePrefix,
  roomSystemText,
  rosterFoldsMember,
} from "./roomPresentation.ts";

describe("mentionQueryAt", () => {
  it.each([
    ["@co", 3, { start: 0, query: "co" }],
    ["ask @", 5, { start: 4, query: "" }],
    ["email me@host", 13, null],
    ["@codex done", 11, null],
    ["ask @实现", 7, { start: 4, query: "实现" }],
  ] as const)("%s at %i", (text, caret, expected) => {
    expect(mentionQueryAt(text, caret)).toEqual(expected);
  });
});

const systemMessage = (
  systemKind: RoomMessage["systemKind"],
  systemArgs: Record<string, string>,
): RoomMessage => ({
  id: RoomMessageId.make("m"),
  roomId: TaskGroupId.make("room"),
  seq: 4,
  author: { type: "system" },
  kind: "system",
  replyTo: null,
  mentions: [],
  text: "",
  sourceRunId: null,
  batchSeq: null,
  systemKind,
  systemArgs,
  createdAt: "2026-12-02T00:00:00.000Z",
});

it("says who changed the room notice", () => {
  const change = (editor: string, text: string) =>
    roomSystemText(systemMessage("notice-changed", { editor, revision: "2", text }));
  expect(change("user", "Ship Friday.")).toBe("You updated the notice.");
  expect(change("codex", "")).toBe("@codex cleared the notice.");
});

it("names members in system lines the way the room names them", () => {
  const names: Record<string, string> = { "thread-lint": "Gemini (梳理 Lint…)" };
  const nameOf = (handle: string, threadId: string | undefined) =>
    (threadId === undefined ? undefined : names[threadId]) ?? `@${handle}`;
  const line = (kind: RoomMessage["systemKind"], args: Record<string, string>) =>
    roomSystemText(systemMessage(kind, args), undefined, nameOf);
  expect(line("member-joined", { handle: "gemini-17", threadId: "thread-lint" })).toBe(
    "Gemini (梳理 Lint…) joined.",
  );
  expect(
    line("notice-changed", {
      editor: "gemini-17",
      threadId: "thread-lint",
      revision: "3",
      text: "x",
    }),
  ).toBe("Gemini (梳理 Lint…) updated the notice.");
  expect(line("member-left", { handle: "gemini-10", threadId: "thread-gone" })).toBe(
    "@gemini-10 left.",
  );
});

it("sums folded system lines by what happened", () => {
  const kinds = (...list: Array<RoomMessage["systemKind"]>) =>
    roomSystemGroupText(list.map((systemKind) => ({ systemKind })));
  expect(kinds("member-joined", "member-joined", "notice-changed")).toBe(
    "2 members joined · Notice updated once",
  );
  expect(kinds("notice-changed", "member-left", "notice-changed", "notice-changed")).toBe(
    "1 member left · Notice updated 3 times",
  );
});

it("says whom a message wakes when it mentions no one", () => {
  expect(composerAudience(2)).toBe("Wakes every member");
  expect(composerAudience(0)).toBe("No members yet");
});

it("folds a settled member away in the roster unless it works or waits on the user", () => {
  expect(rosterFoldsMember(true, "idle")).toBe(true);
  expect(rosterFoldsMember(true, "failed")).toBe(true);
  expect(rosterFoldsMember(false, "idle")).toBe(false);
  for (const status of [
    "working",
    "working-private",
    "queued",
    "needs-approval",
    "asking",
  ] as const)
    expect(rosterFoldsMember(true, status)).toBe(false);
});

it("cuts a thread title to its first few characters, counting CJK as wide", () => {
  expect(roomTitlePrefix("实现群聊（Room）Phase 2")).toBe("实现群聊（Room）…");
  expect(roomTitlePrefix("Room member Alpha")).toBe("Room member Alph…");
  expect(roomTitlePrefix("Fix the build")).toBe("Fix the build");
});
