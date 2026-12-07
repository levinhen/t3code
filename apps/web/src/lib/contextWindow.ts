import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";

export function formatContextWindowTokens(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "0";
  }
  if (value < 1_000) {
    return `${Math.round(value)}`;
  }
  if (value < 10_000) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  if (value < 999_500) {
    return `${Math.round(value / 1_000)}k`;
  }
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
}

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
