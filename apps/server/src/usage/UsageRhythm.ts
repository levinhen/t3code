import {
  USAGE_RHYTHM_HOURS,
  type UsageRhythm as UsageRhythmResult,
  type UsageRhythmInput,
  type UsageRhythmProfile,
  usageRhythmHour,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as TurnUsageHistory from "./TurnUsageHistory.ts";

const LOOKBACK_DAYS = 28;
const DAY_MS = 24 * 60 * 60 * 1000;

export class UsageRhythm extends Context.Service<
  UsageRhythm,
  {
    /** When the last four weeks of T3 turns started, by local hour of the week. */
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
  const profiles = new Map<string, { days: Set<string>; hours: number[] }>();
  const profile = (key: string) => {
    let entry = profiles.get(key);
    if (entry === undefined) {
      entry = { days: new Set(), hours: Array.from({ length: USAGE_RHYTHM_HOURS }, () => 0) };
      profiles.set(key, entry);
    }
    return entry;
  };
  for (const turn of turns) {
    const startedAtMs = turn.completedAtMs - (turn.durationMs ?? 0);
    const hour = usageRhythmHour(startedAtMs, timeZone);
    const day = dayFormat.format(startedAtMs);
    const { totals } = turn;
    const tokens =
      totals.uncachedInputTokens +
      totals.cachedInputTokens +
      totals.cacheCreationTokens +
      totals.outputTokens;
    for (const entry of [profile(""), profile(turn.driver)]) {
      entry.days.add(day);
      entry.hours[hour]! += tokens;
    }
  }
  const finish = (key: string): UsageRhythmProfile => {
    const entry = profile(key);
    return { activeDays: entry.days.size, hours: entry.hours };
  };
  const overall = finish("");
  return {
    timeZone,
    overall,
    drivers: Object.fromEntries(
      [...profiles.keys()].filter((key) => key !== "").map((key) => [key, finish(key)]),
    ),
  };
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
