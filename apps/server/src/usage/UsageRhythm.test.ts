import { describe, expect, it } from "@effect/vitest";

import type { TurnUsage } from "./TurnUsageHistory.ts";
import { buildUsageRhythm } from "./UsageRhythm.ts";

function turn(driver: string, startedAt: string, durationMs: number | null, tokens: number) {
  return {
    driver,
    model: "model",
    completedAtMs: Date.parse(startedAt) + (durationMs ?? 0),
    durationMs,
    totals: {
      uncachedInputTokens: tokens / 2,
      cachedInputTokens: tokens / 4,
      cacheCreationTokens: 0,
      outputTokens: tokens / 4,
      reasoningTokens: 0,
    },
  } satisfies TurnUsage;
}

describe("buildUsageRhythm", () => {
  it("counts each turn's tokens in the local hour of the week it started", () => {
    const rhythm = buildUsageRhythm(
      [
        // Monday 10:30 and 13:00 in Shanghai.
        turn("claudeAgent", "2026-12-07T02:30:00.000Z", 45 * 60_000, 400),
        turn("claudeAgent", "2026-12-07T05:00:00.000Z", 60_000, 100),
        // Saturday 23:10 in Shanghai, still Saturday 15:10 in UTC.
        turn("codex", "2026-12-12T15:10:00.000Z", null, 800),
      ],
      "Asia/Shanghai",
    );

    expect(rhythm.timeZone).toBe("Asia/Shanghai");
    expect(rhythm.overall.activeDays).toBe(2);
    expect(rhythm.overall.hours[10]).toBe(400);
    expect(rhythm.overall.hours[13]).toBe(100);
    expect(rhythm.overall.hours[5 * 24 + 23]).toBe(800);
    expect(rhythm.overall.hours.reduce((sum, tokens) => sum + tokens, 0)).toBe(1300);
    expect(rhythm.drivers.claudeAgent?.activeDays).toBe(1);
    expect(rhythm.drivers.claudeAgent?.hours[5 * 24 + 23]).toBe(0);
    expect(rhythm.drivers.codex?.hours[5 * 24 + 23]).toBe(800);
  });

  it("reads an unknown zone as UTC", () => {
    const rhythm = buildUsageRhythm(
      [turn("codex", "2026-12-07T02:30:00.000Z", 0, 10)],
      "Mars/Olympus",
    );
    expect(rhythm.timeZone).toBe("UTC");
    expect(rhythm.overall.hours[2]).toBe(10);
  });

  it("is empty without turns", () => {
    const rhythm = buildUsageRhythm([], "UTC");
    expect(rhythm.overall).toEqual({ activeDays: 0, hours: Array.from({ length: 168 }, () => 0) });
    expect(rhythm.drivers).toEqual({});
  });
});
