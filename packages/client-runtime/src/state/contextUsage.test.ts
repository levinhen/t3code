import { ProviderThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { contextBreakdownRows, deriveThreadContextUsage } from "./contextUsage.ts";
import type { ThreadStructure } from "./models.ts";
import { v2Projection } from "./orchestrationV2TestFixtures.ts";

describe("deriveThreadContextUsage", () => {
  it("reads the active conversation against its compaction window", () => {
    const active = ProviderThreadId.make("provider-thread-active");
    const retired = ProviderThreadId.make("provider-thread-retired");
    const providerThread = (id: ProviderThreadId) => ({
      id,
      contextUsage: null,
      updatedAt: DateTime.makeUnsafe("2026-12-02T10:00:00.000Z"),
    });
    const projection = {
      ...v2Projection,
      thread: { ...v2Projection.thread, activeProviderThreadId: active },
      providerThreads: [providerThread(retired), providerThread(active)],
      providerTurns: [
        {
          providerThreadId: active,
          tokenUsage: {
            usedTokens: 286_000,
            maxTokens: 1_000_000,
            autoCompactWindow: 400_000,
            updatedAt: "2026-12-02T10:05:00.000Z",
            contextBreakdown: { systemPrompt: 3_000 },
          },
        },
        {
          providerThreadId: retired,
          tokenUsage: {
            usedTokens: 900_000,
            maxTokens: 1_000_000,
            updatedAt: "2026-12-02T10:10:00.000Z",
            contextBreakdown: { systemPrompt: 9_000 },
          },
        },
      ],
    } as unknown as ThreadStructure;
    const usage = deriveThreadContextUsage(projection, []);
    expect(usage).toMatchObject({
      limit: 400_000,
      usedPercent: 72,
      breakdown: { systemPrompt: 3_000 },
      window: { usedTokens: 286_000 },
    });
    expect(deriveThreadContextUsage({ ...projection, providerTurns: [] }, [])).toBeNull();
  });
});

describe("contextBreakdownRows", () => {
  it("fills the rest of the used tokens with messages and the rest of the window with free space", () => {
    expect(
      contextBreakdownRows(50_000, 200_000, {
        systemPrompt: 3_000,
        systemTools: 15_000,
        memoryFiles: 2_000,
      }),
    ).toEqual([
      { id: "systemPrompt", tokens: 3_000, share: 0.015 },
      { id: "systemTools", tokens: 15_000, share: 0.075 },
      { id: "memoryFiles", tokens: 2_000, share: 0.01 },
      { id: "messages", tokens: 30_000, share: 0.15 },
      { id: "free", tokens: 150_000, share: 0.75 },
    ]);
  });

  it("measures shares against the used tokens when the window is unknown", () => {
    expect(contextBreakdownRows(20_000, null, { systemTools: 5_000 })).toEqual([
      { id: "systemTools", tokens: 5_000, share: 0.25 },
      { id: "messages", tokens: 15_000, share: 0.75 },
    ]);
  });

  it("drops a breakdown that no longer fits the usage, as after a clear", () => {
    expect(contextBreakdownRows(0, 200_000, { systemTools: 15_000 })).toBeNull();
    expect(contextBreakdownRows(50_000, 200_000, null)).toBeNull();
  });
});
