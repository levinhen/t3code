import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { tightestThreadLimit } from "./ComposerUsageLimitsIndicator.logic";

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
