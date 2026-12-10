import { ProviderDriverKind, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { roomInviteFor, roomInviteTitle, roomSpeakerModelName } from "./room.logic";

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
