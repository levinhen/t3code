import type {
  ProviderInstanceId,
  ServerProvider,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";

import { resolveThreadDetailsLimits, resolveThreadHttpQuotas } from "./ThreadDetailsUsage.logic";

export interface TightestLimit {
  readonly label: string;
  /** Room left in the window, from 0 to 100. */
  readonly left: number;
}

/** The thread details card's limit window with the least room left, or null when it shows none. */
export function tightestThreadLimit(
  providerInstanceId: ProviderInstanceId | null,
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): TightestLimit | null {
  const resolved = resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now);
  const windows: TightestLimit[] =
    resolved?.kind === "pool"
      ? resolved.windows.map((window) => ({ label: window.label, left: window.remainingPercent }))
      : resolved && limitsNotice(resolved.limits) === null
        ? resolved.limits.windows.map((window) => ({
            label: window.label,
            left: remainingPercent(window),
          }))
        : [];
  for (const { window } of resolveThreadHttpQuotas(providerInstanceId, sources)) {
    windows.push({ label: window.label, left: remainingPercent(window) });
  }
  let tightest: TightestLimit | null = null;
  for (const window of windows) {
    if (tightest === null || window.left < tightest.left) tightest = window;
  }
  return tightest;
}
