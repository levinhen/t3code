import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  askInDraft,
  completeMentionInDraft,
  draftRecipients,
  roomSpeakers,
  unaskInDraft,
} from "./room-logic";

describe("room composer drafts", () => {
  it("asks a member by putting its handle first, once", () => {
    expect(askInDraft("please review", "codex")).toBe("@codex please review");
    expect(askInDraft("@claude please review", "codex")).toBe("@codex @claude please review");
    expect(askInDraft("@codex please review", "codex")).toBe("@codex please review");
    // A later mention only refers to the member, so asking it still puts it first.
    expect(askInDraft("ask @codex", "codex")).toBe("@codex ask @codex");
  });

  it("takes one leading mention off, or all of them, and leaves later mentions alone", () => {
    expect(unaskInDraft("@codex @claude, review", "codex")).toBe("@claude review");
    expect(unaskInDraft("@codex review", "codex")).toBe("review");
    expect(unaskInDraft("@codex @claude review", null)).toBe("review");
    expect(unaskInDraft("review with @codex", "codex")).toBe("review with @codex");
  });

  it("completes the mention being typed and puts the caret after it", () => {
    expect(completeMentionInDraft("ask @co now", 7, "codex")).toEqual({
      text: "ask @codex  now",
      caret: 11,
    });
    expect(completeMentionInDraft("no mention", 10, "codex")).toBeNull();
  });

  it("wakes the members the draft starts with and the one it replies to", () => {
    const speakers = [{ handle: "codex" }, { handle: "claude" }, { handle: "grok" }];
    expect(draftRecipients("@claude hi", speakers, null)).toEqual([{ handle: "claude" }]);
    expect(draftRecipients("hi @claude", speakers, "grok")).toEqual([{ handle: "grok" }]);
    expect(draftRecipients("@all hi", speakers, "grok")).toEqual([]);
    expect(draftRecipients("hi", speakers, null)).toEqual([]);
  });
});

it("names members by the name the user gave, else model and effort, else handle", () => {
  const instanceId = ProviderInstanceId.make("claudeAgent");
  const providers = [
    {
      instanceId,
      driver: ProviderDriverKind.make("claudeAgent"),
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
    },
  ];
  const thread = (title: string) => ({
    title,
    modelSelection: {
      instanceId,
      model: "claude-opus-5-5",
      options: [{ id: "effort", value: "xhigh" }],
    },
  });
  const speakers = roomSpeakers({
    members: [
      { threadId: ThreadId.make("a"), handle: "claude", displayName: null },
      { threadId: ThreadId.make("b"), handle: "claude-2", displayName: "Reviewer" },
      { threadId: ThreadId.make("c"), handle: "codex", displayName: null },
    ],
    threads: [thread("Fix the build"), thread("Review"), null],
    providers,
  });
  expect(speakers.map((speaker) => [speaker.name, speaker.title, speaker.tone])).toEqual([
    ["Opus 5.5 xh", "Fix the build", 0],
    ["Reviewer", "Review", 1],
    ["@codex", null, 2],
  ]);
  expect(speakers[0]!.driver).toBe("claudeAgent");
  expect(speakers[2]!.driver).toBeNull();
});
