import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  applyMention,
  composerAudience,
  mentionQueryAt,
  roomSpeakerModelName,
  roomTitlePrefix,
  typedMentions,
} from "./room.logic";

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
  expect(composerAudience({ names: [], memberCount: 2 })).toBe("Wakes every member");
  expect(composerAudience({ names: ["Opus 5.5 xh (Fix)"], memberCount: 2 })).toBe(
    "Wakes Opus 5.5 xh (Fix)",
  );
  expect(composerAudience({ names: [], memberCount: 0 })).toBe("No members yet");
});

it("names a member by its model and abbreviated effort, the default effort when none is picked", () => {
  const instanceId = ProviderInstanceId.make("claudeAgent");
  const provider = {
    driverKind: ProviderDriverKind.make("claudeAgent"),
    models: [
      {
        slug: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        shortName: "Opus 5.5",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "effort",
              label: "Effort",
              type: "select" as const,
              options: [
                { id: "high", label: "High", isDefault: true },
                { id: "xhigh", label: "Extra High" },
              ],
            },
          ],
        },
      },
    ],
  };
  const selection = (options?: ReadonlyArray<{ id: string; value: string }>) => ({
    instanceId,
    model: "claude-opus-5-5",
    ...(options === undefined ? {} : { options }),
  });
  expect(roomSpeakerModelName(selection([{ id: "effort", value: "xhigh" }]), provider)).toBe(
    "Opus 5.5 xh",
  );
  expect(roomSpeakerModelName(selection(), provider)).toBe("Opus 5.5 high");
  expect(roomSpeakerModelName({ ...selection(), model: "gone" }, provider)).toBe("gone");
});

it("cuts a thread title to its first few characters, counting CJK as wide", () => {
  expect(roomTitlePrefix("实现群聊（Room）Phase 2")).toBe("实现群聊（Room）…");
  expect(roomTitlePrefix("Room member Alpha")).toBe("Room member Alph…");
  expect(roomTitlePrefix("Fix the build")).toBe("Fix the build");
});
