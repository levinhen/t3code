import {
  EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  collectProviderUsageLimits,
  displayLimitWindows,
  elapsedShare,
  hubRoutes,
  instanceHubs,
  remainingPercent,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";

// Copy of upstream's apps/web/src/components/chat/ThreadDetailsUsage.logic.ts (the thread details
// card still uses that one) so mobile can read it; mirror upstream edits to it here.
export type ThreadDetailsLimits =
  | { readonly kind: "instance"; readonly limits: ServerProviderUsageLimits }
  | { readonly kind: "pool"; readonly windows: readonly LimitPoolWindow[] };

// collectLimitAccounts keys its input by environment; the card reads one, so any id serves.
const CARD_ENVIRONMENT = EnvironmentId.make("thread-details");

export function resolveThreadDetailsLimits(
  providerInstanceId: ProviderInstanceId | null,
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ThreadDetailsLimits | null {
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  if (!provider) return null;
  const report = collectProviderUsageLimits(provider.instanceId, providers, sources, now, model);
  // Only this instance's data: the report keeps one instance per login, and any other entry may be
  // a different login or workspace, so fall back to the instance's own snapshot.
  const own =
    report?.accounts.find((entry) => entry.instanceId === provider.instanceId)?.limits ??
    provider.usageLimits;
  if (!own) return null;
  const hubs = instanceHubs(provider, sources);
  if (limitsNotice(own) === null || hubs.length === 0) return { kind: "instance", limits: own };
  // An instance sent to a hub reads no limits of its own; its hub pools the accounts it spends.
  return hubPool(provider.driver, model, providers, hubs, now) ?? { kind: "instance", limits: own };
}

export function resolveThreadHttpQuotas(
  providerInstanceId: ProviderInstanceId | null,
  sources: UsageLimitSourceSnapshots,
) {
  if (providerInstanceId === null) return [];
  return sources.flatMap((source) =>
    source.kind === "http"
      ? (source.quotaAccounts ?? []).flatMap((account) =>
          account.providerInstanceId === providerInstanceId
            ? account.windows.map((window) => ({
                key: JSON.stringify([source.id, account.id, window.id]),
                accountLabel: account.label,
                window,
              }))
            : [],
        )
      : [],
  );
}

function hubPool(
  driver: ServerProvider["driver"],
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ThreadDetailsLimits | null {
  const routes = hubRoutes(sources, driver, model);
  const routed = sources.map((source) => ({
    ...source,
    accounts: source.accounts.filter(routes),
  }));
  const readable = routed
    .flatMap((source) => source.accounts)
    .filter((account) => limitsNotice(account.usageLimits) === null);
  if (readable.length === 0) return null;
  // A signed-in login joins the pool only as a fresher reading of an account the hub routes to.
  const signedIn = providers.filter((provider) =>
    readable.some(
      (account) =>
        account.driver === provider.driver &&
        account.workspaceId === provider.auth.workspaceId &&
        account.email !== undefined &&
        account.email.toLowerCase() === provider.auth.email?.toLowerCase(),
    ),
  );
  const presentations = new Map([
    [
      CARD_ENVIRONMENT,
      {
        entry: { target: { label: "" } },
        serverConfig: { providers: signedIn, usageLimitSources: routed },
      },
    ],
  ]);
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  return pools.length > 0 ? { kind: "pool", windows: pools.flatMap(displayLimitWindows) } : null;
}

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

export type LimitProjection =
  | { readonly kind: "atReset"; readonly usedPercent: number }
  | { readonly kind: "runsOut"; readonly at: number };

// Early in a window one burst of work swamps the average rate.
const MIN_PROJECTION_ELAPSED = 0.1;

/**
 * Where the window ends up if spending keeps its average rate so far: the share used by the reset,
 * or when it runs out first. Null without a reset clock, too early to tell, or already spent.
 */
export function projectLimit(
  window: ServerProviderUsageWindow,
  now: number,
): LimitProjection | null {
  const elapsed = elapsedShare(window, now);
  if (elapsed === null || elapsed < MIN_PROJECTION_ELAPSED || window.usedPercent >= 100) {
    return null;
  }
  const atReset = window.usedPercent / elapsed;
  if (atReset <= 100) return { kind: "atReset", usedPercent: Math.round(atReset) };
  const spentMs = elapsed * (window.windowDurationMins ?? 0) * 60_000;
  return { kind: "runsOut", at: now - spentMs + (spentMs * 100) / window.usedPercent };
}
