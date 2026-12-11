import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { projectLimit, tightestThreadLimit } from "./threadUsageLimits.ts";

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

describe("projectLimit", () => {
  // A 5h window that resets at 14:00, so 12:00 is 60% of the way through.
  const window = {
    id: "primary",
    kind: "session",
    label: "Session",
    resetsAt: "2026-12-07T14:00:00.000Z",
    windowDurationMins: 300,
  } as const;

  it("projects the share used by the reset at the rate so far", () => {
    expect(projectLimit({ ...window, usedPercent: 30 }, now)).toEqual({
      kind: "atReset",
      usedPercent: 50,
    });
  });

  it("says when the window runs out before it resets", () => {
    // 90% in 3h is 30% an hour, so the last 10% lasts 20 minutes.
    expect(projectLimit({ ...window, usedPercent: 90 }, now)).toEqual({
      kind: "runsOut",
      at: Date.parse("2026-12-07T12:20:00.000Z"),
    });
  });

  it("waits for a tenth of the window and skips spent or unclocked windows", () => {
    const early = Date.parse("2026-12-07T09:20:00.000Z");
    expect(projectLimit({ ...window, usedPercent: 30 }, early)).toBeNull();
    expect(projectLimit({ ...window, usedPercent: 100 }, now)).toBeNull();
    const { id, kind, label, resetsAt } = window;
    expect(projectLimit({ id, kind, label, resetsAt, usedPercent: 30 }, now)).toBeNull();
  });
});
