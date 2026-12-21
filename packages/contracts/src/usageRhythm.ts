import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Rhythm hours run Monday 00:00 to Sunday 23:00, local time. */
export const USAGE_RHYTHM_HOURS = 168;

export const UsageRhythmInput = Schema.Struct({
  /** IANA zone the hours are counted in. */
  timeZone: TrimmedNonEmptyString,
});
export type UsageRhythmInput = typeof UsageRhythmInput.Type;

/** When T3's turns ran over the last few weeks, so limit pace and forecasts can follow the user's hours. */
export const UsageRhythm = Schema.Struct({
  timeZone: TrimmedNonEmptyString,
  /** Local days with at least one turn. */
  activeDays: NonNegativeInt,
  /** Tokens of the turns started in each hour of the week, across every provider. */
  hours: Schema.Array(NonNegativeInt),
});
export type UsageRhythm = typeof UsageRhythm.Type;

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const hourFormats = new Map<string, Intl.DateTimeFormat>();

/** The rhythm hour `ms` falls in; throws a RangeError for an unknown zone. */
export function usageRhythmHour(ms: number, timeZone: string): number {
  let format = hourFormats.get(timeZone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      hour: "numeric",
      hourCycle: "h23",
    });
    hourFormats.set(timeZone, format);
  }
  let weekday = 0;
  let hour = 0;
  for (const part of format.formatToParts(ms)) {
    if (part.type === "weekday") weekday = Math.max(0, WEEKDAYS.indexOf(part.value));
    else if (part.type === "hour") hour = Number(part.value) % 24;
  }
  return weekday * 24 + hour;
}
