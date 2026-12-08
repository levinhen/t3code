import type {
  ProviderInstanceId,
  ServerProvider,
  ServerProviderUsageWindow,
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

/** Whether sending with `model` spends this window; mirrors `exhaustedUsageWindow`'s scoping. */
function metersModel(
  driver: ServerProvider["driver"] | undefined,
  window: ServerProviderUsageWindow,
  model: string | null,
): boolean {
  if (model === null) return true;
  if (window.modelIds !== undefined && !window.modelIds.includes(model)) return false;
  if (window.providerIds !== undefined && !window.providerIds.includes(model.split("/")[0] ?? "")) {
    return false;
  }
  if (driver !== "antigravity") return true;
  // `agy usage` meters Gemini and Claude/GPT ("3p-") models in separate buckets.
  const family = model.match(/^(gemini|claude|gpt)-/)?.[1];
  const pool = window.id.match(/^(gemini|3p)-/)?.[1];
  return (
    pool === undefined || family === undefined || (pool === "gemini") === (family === "gemini")
  );
}

/** The limit window with the least room left among those the selected model spends, or null. */
export function tightestThreadLimit(
  providerInstanceId: ProviderInstanceId | null,
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): TightestLimit | null {
  const resolved = resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now);
  const driver = providers.find((provider) => provider.instanceId === providerInstanceId)?.driver;
  const windows: TightestLimit[] =
    resolved?.kind === "pool"
      ? resolved.windows.map((window) => ({ label: window.label, left: window.remainingPercent }))
      : resolved && limitsNotice(resolved.limits) === null
        ? resolved.limits.windows
            .filter((window) => metersModel(driver, window, model))
            .map((window) => ({ label: window.label, left: remainingPercent(window) }))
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
