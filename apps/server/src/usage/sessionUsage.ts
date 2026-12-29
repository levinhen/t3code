import type { UsageProviderKind, UsageTokenTotals } from "@t3tools/contracts/usage";

/** What one provider session used in a window, however many days, models or files it spans. */
export interface SessionUsage {
  readonly provider: UsageProviderKind;
  readonly sessionId: string;
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly unpricedTokens: number;
}

export const usageTotalTokens = (totals: UsageTokenTotals) =>
  totals.uncachedInputTokens +
  totals.cachedInputTokens +
  totals.cacheCreationTokens +
  totals.outputTokens;

export class SessionUsageTotals {
  readonly #sessions = new Map<string, { -readonly [K in keyof SessionUsage]: SessionUsage[K] }>();

  add(
    provider: UsageProviderKind,
    sessionId: string,
    used: {
      readonly totals: UsageTokenTotals;
      readonly costUsd: number;
      readonly unpricedTokens: number;
    },
  ): void {
    if (sessionId.length === 0) return;
    const key = `${provider}\u0000${sessionId}`;
    let held = this.#sessions.get(key);
    if (held === undefined) {
      held = { provider, sessionId, totalTokens: 0, costUsd: 0, unpricedTokens: 0 };
      this.#sessions.set(key, held);
    }
    held.totalTokens += usageTotalTokens(used.totals);
    held.costUsd += used.costUsd;
    held.unpricedTokens += used.unpricedTokens;
  }

  values(): readonly SessionUsage[] {
    return [...this.#sessions.values()];
  }
}
