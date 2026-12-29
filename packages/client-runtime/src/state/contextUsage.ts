import type { OrchestrationV2ContextBreakdown } from "@t3tools/contracts/orchestrationV2";

import {
  type ContextWindowSnapshot,
  deriveLatestContextWindowSnapshot,
  latestProviderTurnContextBreakdown,
  latestProviderTurnTokenUsage,
} from "./contextWindow.ts";
import type { ThreadStructure, ThreadStructureTurnItem } from "./models.ts";

/** Where the context runs out: auto-compaction when it comes before the model's window. */
export function contextWindowLimit(
  usage: Pick<ContextWindowSnapshot, "maxTokens" | "autoCompactThreshold" | "autoCompactWindow">,
): number | null {
  const maxTokens = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  return (
    [usage.autoCompactWindow, usage.autoCompactThreshold].find(
      (tokens): tokens is number =>
        tokens != null && tokens > 0 && (maxTokens === null || tokens < maxTokens),
    ) ?? maxTokens
  );
}

export function contextWindowUsedPercent(usedTokens: number, limit: number): number {
  return Math.round(Math.max(0, Math.min(100, (usedTokens / limit) * 100)));
}

export function contextWindowTone(usedPercent: number): "error" | "warning" | null {
  return usedPercent >= 90 ? "error" : usedPercent >= 80 ? "warning" : null;
}

export interface ThreadContextUsage {
  readonly window: ContextWindowSnapshot;
  /** See `contextWindowLimit`. */
  readonly limit: number | null;
  /** Share of `limit` used, from 0 to 100; null without a limit. */
  readonly usedPercent: number | null;
  readonly breakdown: OrchestrationV2ContextBreakdown | null;
}

/** The context of the thread's active provider conversation, as its Context row reads it. */
export function deriveThreadContextUsage(
  projection: Pick<
    ThreadStructure,
    "thread" | "contextTransfers" | "providerThreads" | "providerTurns"
  > | null,
  visibleTurnItems: ReadonlyArray<{ readonly item: ThreadStructureTurnItem }>,
): ThreadContextUsage | null {
  if (projection === null) return null;
  const providerThread = projection.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  const window = deriveLatestContextWindowSnapshot(
    visibleTurnItems,
    latestProviderTurnTokenUsage(projection.providerTurns, projection, providerThread),
    providerThread,
  );
  if (window === null) return null;
  const limit = contextWindowLimit(window);
  return {
    window,
    limit,
    usedPercent: limit === null ? null : contextWindowUsedPercent(window.usedTokens, limit),
    breakdown: latestProviderTurnContextBreakdown(projection.providerTurns, providerThread),
  };
}

export type ContextBreakdownRowId = keyof OrchestrationV2ContextBreakdown | "messages" | "free";

export interface ContextBreakdownRow {
  readonly id: ContextBreakdownRowId;
  readonly tokens: number;
  /** Share of the window, or of the used tokens when the window is unknown, from 0 to 1. */
  readonly share: number;
}

const CONTEXT_BREAKDOWN_ORDER = [
  "systemPrompt",
  "systemTools",
  "mcpTools",
  "customAgents",
  "memoryFiles",
  "skills",
] as const satisfies ReadonlyArray<keyof OrchestrationV2ContextBreakdown>;

/**
 * The breakdown's fixed rows, then messages as the rest of the used tokens, then free space.
 * Null when the fixed rows outgrow the usage, as after a clear, since they no longer describe it.
 */
export function contextBreakdownRows(
  usedTokens: number,
  maxTokens: number | null,
  breakdown: OrchestrationV2ContextBreakdown | null,
): readonly ContextBreakdownRow[] | null {
  if (breakdown === null) return null;
  const fixed = CONTEXT_BREAKDOWN_ORDER.flatMap((id) => {
    const tokens = breakdown[id] ?? 0;
    return tokens > 0 ? [{ id, tokens }] : [];
  });
  const fixedTokens = fixed.reduce((total, row) => total + row.tokens, 0);
  if (fixed.length === 0 || fixedTokens > usedTokens) return null;
  const rows: Array<Omit<ContextBreakdownRow, "share">> = [
    ...fixed,
    { id: "messages", tokens: usedTokens - fixedTokens },
  ];
  if (maxTokens !== null && maxTokens > usedTokens) {
    rows.push({ id: "free", tokens: maxTokens - usedTokens });
  }
  const whole = maxTokens !== null && maxTokens >= usedTokens ? maxTokens : usedTokens;
  return rows
    .filter((row) => row.tokens > 0)
    .map((row) => ({ ...row, share: whole > 0 ? row.tokens / whole : 0 }));
}
