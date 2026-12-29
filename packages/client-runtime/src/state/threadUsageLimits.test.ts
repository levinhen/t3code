import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { tightestThreadLimit } from "./threadUsageLimits.ts";

const now = Date.parse("2026-12-07T12:00:00.000Z");
const checkedAt = "2026-12-07T11:59:00.000Z";
const instanceId = ProviderInstanceId.make("codex");

function codexWith(usageLimits: ServerProviderUsageLimits): ServerProvider {
  return {
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}

describe("tightestThreadLimit", () => {
  it("picks the window with the least room left", () => {
    const provider = codexWith({
      checkedAt,
      windows: [
        {
          id: "primary",
          kind: "session",
          label: "Session",
          usedPercent: 30,
          resetsAt: "2026-12-07T14:00:00.000Z",
        },
        {
          id: "secondary",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 85,
          resetsAt: "2026-12-10T00:00:00.000Z",
        },
      ],
    });
    expect(tightestThreadLimit(instanceId, null, [provider], [], now)).toEqual({
      label: "Weekly",
      left: 15,
    });
  });

  it("reads only the Antigravity pool that meters the selected model", () => {
    const agyId = ProviderInstanceId.make("antigravity");
    const agy: ServerProvider = {
      ...codexWith({
        checkedAt,
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini Models · 5-hour",
            usedPercent: 100,
            resetsAt: "2026-12-07T14:00:00.000Z",
          },
          {
            id: "3p-weekly",
            kind: "weekly",
            label: "Claude and GPT models · Weekly",
            usedPercent: 40,
            resetsAt: "2026-12-10T00:00:00.000Z",
          },
        ],
      }),
      instanceId: agyId,
      driver: ProviderDriverKind.make("antigravity"),
    };
    expect(tightestThreadLimit(agyId, "claude-opus-5-5", [agy], [], now)).toEqual({
      label: "Claude and GPT models · Weekly",
      left: 60,
    });
    expect(tightestThreadLimit(agyId, "gemini-4-neon", [agy], [], now)).toEqual({
      label: "Gemini Models · 5-hour",
      left: 0,
    });
  });

  it("shows nothing when the provider reports no readable limits", () => {
    const provider = codexWith({
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported", message: "Sign in to see limits." },
    });
    expect(tightestThreadLimit(instanceId, null, [provider], [], now)).toBeNull();
    expect(tightestThreadLimit(null, null, [provider], [], now)).toBeNull();
  });
});
