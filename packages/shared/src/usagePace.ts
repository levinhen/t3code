import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import { USAGE_RHYTHM_HOURS, type UsageRhythm, usageRhythmHour } from "@t3tools/contracts/usageRhythm";

/** How busy each local hour of the week usually is; limit pace and forecasts follow it. */
export interface PaceRhythm {
  readonly timeZone: string;
  /** Monday 00:00 first; only the ratios matter. */
  readonly weights: readonly number[];
}

// A week of history tells working days from the rest.
const MIN_RHYTHM_DAYS = 7;
// Quiet hours still count a little, so work done in them can be forecast.
const QUIET_HOUR_WEIGHT = 0.05;

/** The user's usual hours once there is a week of turns; null keeps pace on the clock. */
export function paceRhythm(rhythm: UsageRhythm): PaceRhythm | null {
  const { hours } = rhythm;
  if (rhythm.activeDays < MIN_RHYTHM_DAYS || hours.length !== USAGE_RHYTHM_HOURS) return null;
  // Weekdays share one day's shape and the weekend another, so each hour has weeks of samples.
  const pooled = hours.map((_, at) => {
    const days = at < 5 * 24 ? [0, 1, 2, 3, 4] : [5, 6];
    return days.reduce((sum, day) => sum + (hours[day * 24 + (at % 24)] ?? 0), 0) / days.length;
  });
  const peak = Math.max(...pooled);
  if (!(peak > 0)) return null;
  return {
    timeZone: rhythm.timeZone,
    weights: pooled.map((weight) => Math.max(weight, peak * QUIET_HOUR_WEIGHT)),
  };
}

const HOUR_MS = 60 * 60_000;

function nextHour(at: number) {
  return (Math.floor(at / HOUR_MS) + 1) * HOUR_MS;
}

function workBetween(rhythm: PaceRhythm | null, from: number, to: number) {
  if (rhythm === null) return Math.max(0, to - from);
  let work = 0;
  for (let at = from; at < to; at = nextHour(at)) {
    work +=
      rhythm.weights[usageRhythmHour(at, rhythm.timeZone)]! * (Math.min(to, nextHour(at)) - at);
  }
  return work;
}

function afterWork(rhythm: PaceRhythm | null, from: number, work: number, until: number) {
  if (rhythm === null) return Math.min(until, from + work);
  let left = work;
  for (let at = from; at < until; at = nextHour(at)) {
    const weight = rhythm.weights[usageRhythmHour(at, rhythm.timeZone)]!;
    const span = weight * (Math.min(until, nextHour(at)) - at);
    if (span >= left) return at + left / weight;
    left -= span;
  }
  return until;
}

/** The share of `[start, end)` behind `now`, counted in the user's usual hours when known. */
export function spanShare(
  start: number,
  now: number,
  end: number,
  rhythm: PaceRhythm | null,
): number {
  if (now <= start) return 0;
  if (now >= end) return 1;
  const done = workBetween(rhythm, start, now);
  return done / (done + workBetween(rhythm, now, end));
}

export type LimitProjection =
  | { readonly kind: "atReset"; readonly usedPercent: number }
  | { readonly kind: "runsOut"; readonly at: number };

// Early in a window one burst of work swamps the rate.
const MIN_PROJECTION_ELAPSED = 0.1;

/**
 * Where the window ends up if spending keeps its pace: the share used by the reset, or when it runs
 * out first. Null without a reset clock, too early to tell, or spent.
 */
export function projectLimit(
  window: ServerProviderUsageWindow,
  now: number,
  rhythm: PaceRhythm | null,
): LimitProjection | null {
  const resetsAt = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
  const start = resetsAt - (window.windowDurationMins ?? 0) * 60_000;
  if (!(start < now && now < resetsAt) || window.usedPercent >= 100) return null;
  const share = spanShare(start, now, resetsAt, rhythm);
  if (share < MIN_PROJECTION_ELAPSED) return null;
  const atReset = window.usedPercent / share;
  if (atReset <= 100) return { kind: "atReset", usedPercent: Math.round(atReset) };
  const workLeft =
    (workBetween(rhythm, start, now) * (100 - window.usedPercent)) / window.usedPercent;
  return { kind: "runsOut", at: afterWork(rhythm, now, workLeft, resetsAt) };
}
