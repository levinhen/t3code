import { USAGE_RHYTHM_HOURS, type UsageRhythm as UsageRhythmResult, type UsageRhythmInput, usageRhythmHour } from "@t3tools/contracts/usageRhythm";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as TurnUsageHistory from "./TurnUsageHistory.ts";

// Eight weeks give each weekday hour forty samples. Every provider's turns count: in a backtest they
// forecast limits better than one provider's turns alone.
const LOOKBACK_DAYS = 56;
const DAY_MS = 24 * 60 * 60 * 1000;

export class UsageRhythm extends Context.Service<
  UsageRhythm,
  {
    /** When the last eight weeks of T3 turns started, by local hour of the week. */
    readonly read: (input: UsageRhythmInput) => Effect.Effect<UsageRhythmResult>;
  }
>()("t3/usage/UsageRhythm") {}

function knownTimeZone(timeZone: string): string {
  try {
    usageRhythmHour(0, timeZone);
    return timeZone;
  } catch {
    return "UTC";
  }
}

export function buildUsageRhythm(
  turns: readonly TurnUsageHistory.TurnUsage[],
  requestedTimeZone: string,
): UsageRhythmResult {
  const timeZone = knownTimeZone(requestedTimeZone);
  const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short" });
  const days = new Set<string>();
  const hours = Array.from({ length: USAGE_RHYTHM_HOURS }, () => 0);
  for (const turn of turns) {
    const startedAtMs = turn.completedAtMs - (turn.durationMs ?? 0);
    const { totals } = turn;
    days.add(dayFormat.format(startedAtMs));
    hours[usageRhythmHour(startedAtMs, timeZone)]! +=
      totals.uncachedInputTokens +
      totals.cachedInputTokens +
      totals.cacheCreationTokens +
      totals.outputTokens;
  }
  return { timeZone, activeDays: days.size, hours };
}

const make = Effect.gen(function* () {
  const history = yield* TurnUsageHistory.TurnUsageHistory;
  const read = Effect.fn("UsageRhythm.read")(function* (input: UsageRhythmInput) {
    const now = yield* Clock.currentTimeMillis;
    const turns = yield* history.read({ sinceMs: now - LOOKBACK_DAYS * DAY_MS, untilMs: now }).pipe(
      // Forecasts fall back to office hours without a rhythm.
      Effect.catch((error) =>
        Effect.logWarning("failed to read T3 turns for the usage rhythm", {
          cause: error.cause,
        }).pipe(Effect.as([])),
      ),
    );
    return buildUsageRhythm(turns, input.timeZone);
  });
  return UsageRhythm.of({ read });
});

export const layer = Layer.effect(UsageRhythm, make).pipe(Layer.provide(TurnUsageHistory.layer));
