import { describe, expect, it } from "vite-plus/test";

import { applyMention, composerAudience, mentionQueryAt, typedMentions } from "./room.logic";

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

it("counts a member's handle typed out in full, but not a partial one or an email", () => {
  const handles = ["beta", "beta-2", "alpha"];
  expect(typedMentions("@beta check this, @alpha.", handles)).toEqual(["beta", "alpha"]);
  expect(typedMentions("@bet and @beta-2x and me@alpha.dev", handles)).toEqual([]);
  expect(typedMentions("ask @beta-2", handles)).toEqual(["beta-2"]);
});

it("says whom a message wakes before it is sent", () => {
  expect(composerAudience({ mentions: [], memberCount: 2 })).toBe("Wakes every member");
  expect(composerAudience({ mentions: ["codex"], memberCount: 2 })).toBe("Wakes @codex");
  expect(composerAudience({ mentions: [], memberCount: 0 })).toBe("No members yet");
});
