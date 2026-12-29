import { NodeId, ProviderThreadId, ProviderTurnId, RunAttemptId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveRunTurnUsageMap,
  deriveThreadUsageSummary,
  latestUsageTurn,
  summarizeTurnUsage,
  type ProjectedUsageTurn,
  type UsageProjection,
  type UsageVisibleTurnItem,
} from "./turnUsage.ts";

const active = ProviderThreadId.make("provider-thread:active");
const previous = ProviderThreadId.make("provider-thread:previous");

function turn(input: {
  readonly providerThreadId?: ProviderThreadId;
  readonly startedAt?: string | null;
  readonly completedAt?: string | null;
  readonly usage?: TurnTokenUsage;
}) {
  return {
    providerThreadId: input.providerThreadId ?? active,
    startedAt:
      input.startedAt === null
        ? null
        : DateTime.makeUnsafe(input.startedAt ?? "2026-11-24T10:00:00Z"),
    completedAt:
      input.completedAt === null
        ? null
        : DateTime.makeUnsafe(input.completedAt ?? "2026-11-24T10:00:20Z"),
    turnTokenUsage: input.usage ?? complete({ inputTokens: 1_000, outputTokens: 400 }),
  };
}

function complete(input: {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number;
}): TurnTokenUsage {
  return {
    usageScope: "main_agent",
    usageStatus: "complete",
    hasSubagents: false,
    ...input,
  };
}

describe("summarizeTurnUsage", () => {
  it("reads cache hit against input that includes cache reads, and speed over wall time", () => {
    expect(
      summarizeTurnUsage(
        turn({
          usage: complete({ inputTokens: 1_000, cachedInputTokens: 900, outputTokens: 400 }),
        }),
      ),
    ).toEqual({
      inputTokens: 1_000,
      cachedInputTokens: 900,
      outputTokens: 400,
      totalTokens: 1_400,
      cacheHitRate: 0.9,
      durationMs: 20_000,
      outputTokensPerSecond: 20,
    });
  });

  it("leaves speed out when the turn is too short to time", () => {
    const summary = summarizeTurnUsage(turn({ completedAt: "2026-11-24T10:00:00.500Z" }));
    expect(summary?.durationMs).toBe(500);
    expect(summary?.outputTokensPerSecond).toBeNull();
  });

  it("ignores partial usage and local commands", () => {
    expect(
      summarizeTurnUsage(
        turn({ usage: { usageScope: "main_agent", usageStatus: "partial", hasSubagents: false } }),
      ),
    ).toBeNull();
    expect(
      summarizeTurnUsage(
        turn({ usage: { ...complete({ inputTokens: 10, outputTokens: 1 }), localCommand: true } }),
      ),
    ).toBeNull();
  });
});

describe("latestUsageTurn", () => {
  it("picks the newest completed turn on the active provider thread", () => {
    const older = turn({ completedAt: "2026-11-24T10:00:20Z" });
    const newer = turn({ completedAt: "2026-11-24T10:05:00Z" });
    const otherProvider = turn({ providerThreadId: previous, completedAt: "2026-11-24T10:09:00Z" });
    const running = turn({ completedAt: null });
    expect(latestUsageTurn([newer, older, otherProvider, running], active)).toBe(newer);
    expect(latestUsageTurn([newer, older, otherProvider], null)).toBe(otherProvider);
  });

  it("returns null when no turn reported complete usage", () => {
    expect(
      latestUsageTurn(
        [
          turn({
            usage: { usageScope: "main_agent", usageStatus: "unavailable", hasSubagents: false },
          }),
        ],
        active,
      ),
    ).toBeNull();
  });
});

function projectedTurn(input: {
  readonly id: string;
  readonly attemptId?: string | null;
  readonly nodeId?: string;
  readonly providerThreadId?: ProviderThreadId;
  readonly startedAt?: string | null;
  readonly completedAt?: string | null;
  readonly promptDropped?: true;
  readonly usage?: TurnTokenUsage;
  readonly legacyUsage?: ProjectedUsageTurn["tokenUsage"];
}): ProjectedUsageTurn {
  return {
    id: ProviderTurnId.make(input.id),
    providerThreadId: input.providerThreadId ?? active,
    nodeId: NodeId.make(input.nodeId ?? `node:${input.id}`),
    runAttemptId:
      input.attemptId === null ? null : RunAttemptId.make(input.attemptId ?? `attempt:${input.id}`),
    startedAt:
      input.startedAt === null
        ? null
        : DateTime.makeUnsafe(input.startedAt ?? "2026-11-24T10:00:00Z"),
    completedAt:
      input.completedAt === null
        ? null
        : DateTime.makeUnsafe(input.completedAt ?? "2026-11-24T10:00:10Z"),
    ...(input.promptDropped ? { promptDropped: true } : {}),
    ...(input.legacyUsage ? { tokenUsage: input.legacyUsage } : {}),
    ...(input.usage ? { turnTokenUsage: input.usage } : {}),
  };
}

describe("deriveRunTurnUsageMap & deriveThreadUsageSummary", () => {
  it("computes per-run usage and cumulative thread totals, steps, cache hit rate, and speed", () => {
    const run1 = RunId.make("run:1");
    const run2 = RunId.make("run:2");
    const runRolledBack = RunId.make("run:rolled-back");
    const threadId = ThreadId.make("thread:1");

    const projection: UsageProjection = {
      thread: { activeProviderThreadId: active },
      runs: [
        {
          id: run1,
          status: "completed",
          startedAt: DateTime.makeUnsafe("2026-11-24T10:00:00Z"),
          completedAt: DateTime.makeUnsafe("2026-11-24T10:00:10Z"),
        },
        {
          id: run2,
          status: "completed",
          startedAt: DateTime.makeUnsafe("2026-11-24T10:01:00Z"),
          completedAt: DateTime.makeUnsafe("2026-11-24T10:01:20Z"),
        },
        {
          id: runRolledBack,
          status: "rolled_back",
          startedAt: DateTime.makeUnsafe("2026-11-24T10:02:00Z"),
          completedAt: DateTime.makeUnsafe("2026-11-24T10:02:10Z"),
        },
      ],
      attempts: [
        { id: RunAttemptId.make("attempt:1a"), runId: run1 },
        { id: RunAttemptId.make("attempt:1b"), runId: run1 },
        { id: RunAttemptId.make("attempt:2"), runId: run2 },
        { id: RunAttemptId.make("attempt:rb"), runId: runRolledBack },
      ],
      providerTurns: [
        projectedTurn({
          id: "pt:1a",
          attemptId: "attempt:1a",
          startedAt: "2026-11-24T10:00:00Z",
          completedAt: "2026-11-24T10:00:05Z",
          usage: complete({ inputTokens: 20_000, cachedInputTokens: 18_000, outputTokens: 400 }),
        }),
        projectedTurn({
          id: "pt:1b",
          attemptId: "attempt:1b",
          startedAt: "2026-11-24T10:00:05Z",
          completedAt: "2026-11-24T10:00:10Z",
          usage: complete({ inputTokens: 21_400, cachedInputTokens: 20_000, outputTokens: 400 }),
        }),
        projectedTurn({
          id: "pt:2",
          attemptId: "attempt:2",
          startedAt: "2026-11-24T10:01:00Z",
          completedAt: "2026-11-24T10:01:20Z",
          usage: complete({
            inputTokens: 467_200,
            cachedInputTokens: 430_000,
            outputTokens: 1_600,
          }),
        }),
        projectedTurn({
          id: "pt:rb",
          attemptId: "attempt:rb",
          usage: complete({ inputTokens: 99_000, cachedInputTokens: 90_000, outputTokens: 1_000 }),
        }),
      ],
    };

    const items: ReadonlyArray<UsageVisibleTurnItem> = [
      { sourceThreadId: threadId, item: { type: "user_message", runId: run1 } },
      { sourceThreadId: threadId, item: { type: "command_execution", runId: run1 } },
      {
        sourceThreadId: threadId,
        item: { type: "file_search", runId: run1, deferredWork: { itemCount: 10 } },
      },
      { sourceThreadId: threadId, item: { type: "assistant_message", runId: run1 } },
      { sourceThreadId: threadId, item: { type: "user_message", runId: run2 } },
      { sourceThreadId: threadId, item: { type: "file_change", runId: run2 } },
      { sourceThreadId: threadId, item: { type: "dynamic_tool", runId: run2 } },
      { sourceThreadId: threadId, item: { type: "subagent", runId: run2 } },
      { sourceThreadId: threadId, item: { type: "assistant_message", runId: run2 } },
      { sourceThreadId: threadId, item: { type: "command_execution", runId: runRolledBack } },
    ];

    const byRun = deriveRunTurnUsageMap(projection, items);
    expect(byRun.has(runRolledBack)).toBe(false);
    expect(byRun.get(run1)).toEqual({
      inputTokens: 41_400,
      cachedInputTokens: 38_000,
      outputTokens: 800,
      totalTokens: 42_200,
      cacheHitRate: 38_000 / 41_400,
      durationMs: 10_000,
      outputTokensPerSecond: 80,
    });
    expect(byRun.get(run2)?.totalTokens).toBe(468_800);

    const threadSummary = deriveThreadUsageSummary(projection, items);
    expect(threadSummary).toEqual({
      turns: 2,
      steps: 15,
      inputTokens: 508_600,
      cachedInputTokens: 468_000,
      outputTokens: 2_400,
      totalTokens: 511_000,
      cacheHitRate: 468_000 / 508_600,
      durationMs: 30_000,
      outputTokensPerSecond: 80,
      lastTurn: byRun.get(run2) ?? null,
    });
  });

  it("folds hot-swap keptRunning continuations onto the merged reply run without double-counting", () => {
    const run1 = RunId.make("run:before-restart");
    const run2 = RunId.make("run:after-restart");
    const threadId = ThreadId.make("thread:1");

    const sharedTurn = projectedTurn({
      id: "pt:shared",
      attemptId: "attempt:2",
      startedAt: "2026-11-24T10:00:00Z",
      completedAt: "2026-11-24T10:00:10Z",
      usage: complete({ inputTokens: 10_000, cachedInputTokens: 8_000, outputTokens: 500 }),
    });
    const projection: UsageProjection = {
      runs: [
        {
          id: run1,
          status: "interrupted",
          startedAt: DateTime.makeUnsafe("2026-11-24T10:00:00Z"),
          completedAt: DateTime.makeUnsafe("2026-11-24T10:00:04Z"),
        },
        {
          id: run2,
          status: "completed",
          startedAt: DateTime.makeUnsafe("2026-11-24T10:00:04Z"),
          completedAt: DateTime.makeUnsafe("2026-11-24T10:00:10Z"),
          restartContinuationOfRunId: run1,
        },
      ],
      attempts: [
        { id: RunAttemptId.make("attempt:1"), runId: run1 },
        { id: RunAttemptId.make("attempt:2"), runId: run2 },
      ],
      providerTurns: [
        projectedTurn({
          id: "pt:early",
          attemptId: "attempt:1",
          startedAt: "2026-11-24T10:00:00Z",
          completedAt: "2026-11-24T10:00:04Z",
          usage: complete({ inputTokens: 5_000, cachedInputTokens: 4_000, outputTokens: 200 }),
        }),
        sharedTurn,
        sharedTurn,
      ],
    };
    const items = [
      { sourceThreadId: threadId, item: { type: "assistant_message", runId: run1 } },
      {
        sourceThreadId: threadId,
        item: { type: "notification", runId: run2, keptRunning: true },
      },
      { sourceThreadId: threadId, item: { type: "assistant_message", runId: run2 } },
    ];

    const byRun = deriveRunTurnUsageMap(projection, items);
    expect(byRun.has(run1)).toBe(false);
    expect(byRun.get(run2)?.totalTokens).toBe(15_700);
    expect(deriveThreadUsageSummary(projection, items)?.turns).toBe(1);
    expect(deriveThreadUsageSummary(projection, items)?.totalTokens).toBe(15_700);
  });

  it("includes settled partial usage and legacy tokenUsage while ignoring unavailable ACP snapshots", () => {
    const runPartial = RunId.make("run:partial");
    const runLegacy = RunId.make("run:legacy");
    const runUnavailable = RunId.make("run:unavailable");

    const projection: UsageProjection = {
      runs: [
        {
          id: runPartial,
          status: "interrupted",
          startedAt: DateTime.makeUnsafe("2026-11-24T10:00:00Z"),
          completedAt: DateTime.makeUnsafe("2026-11-24T10:00:05Z"),
        },
        {
          id: runLegacy,
          status: "completed",
          startedAt: DateTime.makeUnsafe("2026-11-24T10:01:00Z"),
          completedAt: DateTime.makeUnsafe("2026-11-24T10:01:10Z"),
        },
        {
          id: runUnavailable,
          status: "completed",
          startedAt: DateTime.makeUnsafe("2026-11-24T10:02:00Z"),
          completedAt: DateTime.makeUnsafe("2026-11-24T10:02:10Z"),
        },
      ],
      attempts: [
        { id: RunAttemptId.make("attempt:p"), runId: runPartial },
        { id: RunAttemptId.make("attempt:l"), runId: runLegacy },
        { id: RunAttemptId.make("attempt:u"), runId: runUnavailable },
      ],
      providerTurns: [
        projectedTurn({
          id: "pt:p",
          attemptId: "attempt:p",
          usage: {
            usageScope: "main_agent",
            usageStatus: "partial",
            hasSubagents: false,
            inputTokens: 3_000,
            cachedInputTokens: 2_000,
            outputTokens: 150,
          },
        }),
        projectedTurn({
          id: "pt:l",
          attemptId: "attempt:l",
          legacyUsage: {
            usedTokens: 8_200,
            inputTokens: 8_000,
            cachedInputTokens: 6_000,
            outputTokens: 200,
            updatedAt: "2026-11-24T10:01:10Z",
          },
        }),
        projectedTurn({
          id: "pt:u",
          attemptId: "attempt:u",
          usage: {
            usageScope: "main_agent",
            usageStatus: "unavailable",
            hasSubagents: false,
          },
          legacyUsage: {
            usedTokens: 50_000,
            maxTokens: 200_000,
            updatedAt: "2026-11-24T10:02:10Z",
          },
        }),
      ],
    };

    const byRun = deriveRunTurnUsageMap(projection);
    expect(byRun.get(runPartial)?.totalTokens).toBe(3_150);
    expect(byRun.get(runLegacy)?.totalTokens).toBe(8_200);
    expect(byRun.has(runUnavailable)).toBe(false);
    expect(deriveThreadUsageSummary(projection)?.totalTokens).toBe(11_350);
  });
});
