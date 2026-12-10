import { RoomMessageId, TaskGroupId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  composerAudience,
  mentionQueryAt,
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

it("says who changed the room notice", () => {
  const change = (editor: string, text: string) =>
    roomSystemText({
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
      systemKind: "notice-changed",
      systemArgs: { editor, revision: "2", text },
      createdAt: "2026-12-02T00:00:00.000Z",
    });
  expect(change("user", "Ship Friday.")).toBe("You updated the room notice.");
  expect(change("codex", "")).toBe("@codex cleared the room notice.");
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
