import {
  ProviderDriverKind,
  ProviderInstanceId,
  RoomMessageId,
  TaskGroupId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  composerAudience,
  mentionQueryAt,
  roomInviteFor,
  roomInviteTitle,
  roomSpeakerModelName,
  roomTitlePrefix,
  roomSystemText,
  rosterFoldsMember,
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

describe("room invites", () => {
  const candidate = (instanceId: string, model: string) => ({
    key: `model:${instanceId}:${model}`,
    selection: { instanceId: ProviderInstanceId.make(instanceId), model },
    name: model,
    provider: undefined,
  });

  it("names a new member after its model, past the handles members and other invites hold", () => {
    const thread = ThreadId.make("thread-new");
    expect(
      roomInviteFor(candidate("claudeAgent", "claude-opus-5-5"), [], thread).speaker.handle,
    ).toBe("claude");
    expect(
      roomInviteFor(candidate("codex", "gpt-6.2-sol"), ["codex", "codex-2"], thread).speaker.handle,
    ).toBe("codex-3");
  });

  it("gives a new member the color after the members and invites before it", () => {
    const thread = ThreadId.make("thread-new");
    const invite = roomInviteFor(candidate("codex", "gpt-6.2-sol"), ["claude", "codex"], thread);
    expect(invite.speaker.tone).toBe(2);
  });

  it("titles the new thread after the message, without its mentions", () => {
    expect(roomInviteTitle("@codex-2 review the diff", "Auth")).toBe("review the diff");
    expect(roomInviteTitle("@codex-2", "Auth")).toBe("Auth");
  });
});
