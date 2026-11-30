import { describe, expect, it } from "vite-plus/test";

import { applyMention, composerAudience, mentionQueryAt } from "./room.logic";

describe("mentionQueryAt", () => {
  it.each([
    ["@co", 3, { start: 0, query: "co" }],
    ["ask @", 5, { start: 4, query: "" }],
    ["email me@host", 13, null],
    ["@codex done", 11, null],
  ] as const)("%s at %i", (text, caret, expected) => {
    expect(mentionQueryAt(text, caret)).toEqual(expected);
  });
});

it("replaces the typed handle and keeps the rest", () => {
  expect(applyMention("ask @co about it", 7, "codex")).toEqual({
    text: "ask @codex  about it",
    caret: 11,
  });
});

it("says whom a message wakes before it is sent", () => {
  expect(composerAudience({ mentions: [], notifyOnly: false, memberCount: 2 })).toBe(
    "Wakes every member",
  );
  expect(composerAudience({ mentions: ["codex"], notifyOnly: false, memberCount: 2 })).toBe(
    "Wakes @codex",
  );
  expect(composerAudience({ mentions: ["codex"], notifyOnly: true, memberCount: 2 })).toBe(
    "Notify only: wakes no one",
  );
});
