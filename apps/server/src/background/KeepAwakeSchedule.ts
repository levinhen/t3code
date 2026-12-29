import type { KeepAwakeWindow } from "@t3tools/contracts/keepAwakeSchedule";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Stream from "effect/Stream";

import type * as Settings from "../serverSettings.ts";

const minuteOfDay = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

const localMinuteOfDay = Effect.map(
  DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone),
  (now) => {
    const { hour, minute } = DateTime.toParts(now);
    return hour * 60 + minute;
  },
);

export function isWithinKeepAwakeSchedule(
  schedule: ReadonlyArray<KeepAwakeWindow>,
  minute: number,
): boolean {
  return schedule.some((window) => {
    const start = minuteOfDay(window.start);
    const end = minuteOfDay(window.end);
    return start < end ? minute >= start && minute < end : minute >= start || minute < end;
  });
}

/** Whether the machine's local time is inside a scheduled window, rechecked each minute. */
export const scheduledKeepAwake = (settings: Settings.ServerSettingsService["Service"]) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const changes = yield* settings.subscribeChanges;
      const current = yield* settings.getSettings.pipe(
        Effect.map((value) => value.keepAwakeSchedule),
        Effect.orElseSucceed((): ReadonlyArray<KeepAwakeWindow> => []),
      );
      return Stream.concat(
        Stream.succeed(current),
        Stream.map(changes, (value) => value.keepAwakeSchedule),
      );
    }),
  ).pipe(
    Stream.changesWith((left, right) => Equal.equals(left, right)),
    Stream.switchMap((schedule) =>
      schedule.length === 0
        ? Stream.succeed(false)
        : Stream.tick("1 minute").pipe(
            Stream.mapEffect(() =>
              Effect.map(localMinuteOfDay, (minute) => isWithinKeepAwakeSchedule(schedule, minute)),
            ),
          ),
    ),
    Stream.changes,
  );

/** Keeps the machine awake when agents work or a scheduled window is open. */
export const orKeepAwakeSchedule =
  (settings: Settings.ServerSettingsService["Service"]) =>
  <E, R>(working: Stream.Stream<boolean, E, R>) =>
    Stream.zipLatestWith(working, scheduledKeepAwake(settings), (busy, scheduled) =>
      busy || scheduled,
    );
