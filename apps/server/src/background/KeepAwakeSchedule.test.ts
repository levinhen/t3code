import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Settings from "../serverSettings.ts";
import { isWithinKeepAwakeSchedule, scheduledKeepAwake } from "./KeepAwakeSchedule.ts";

const at = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const clock = (minute: number) =>
  `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

describe("isWithinKeepAwakeSchedule", () => {
  it("includes the start and excludes the end", () => {
    const schedule = [{ start: "09:00", end: "18:00" }];
    expect(isWithinKeepAwakeSchedule(schedule, at("08:59"))).toBe(false);
    expect(isWithinKeepAwakeSchedule(schedule, at("09:00"))).toBe(true);
    expect(isWithinKeepAwakeSchedule(schedule, at("17:59"))).toBe(true);
    expect(isWithinKeepAwakeSchedule(schedule, at("18:00"))).toBe(false);
  });

  it("runs past midnight when the end is before the start, and all day when they match", () => {
    const overnight = [{ start: "22:00", end: "07:00" }];
    expect(isWithinKeepAwakeSchedule(overnight, at("23:30"))).toBe(true);
    expect(isWithinKeepAwakeSchedule(overnight, at("03:00"))).toBe(true);
    expect(isWithinKeepAwakeSchedule(overnight, at("12:00"))).toBe(false);
    expect(isWithinKeepAwakeSchedule([{ start: "08:00", end: "08:00" }], at("02:00"))).toBe(true);
  });
});

describe("scheduledKeepAwake", () => {
  // The test clock starts at the epoch; read it in this machine's zone so the window holds it.
  const epoch = DateTime.toParts(
    DateTime.makeZonedUnsafe(0, { timeZone: DateTime.zoneMakeLocal() }),
  );
  const epochMinute = epoch.hour * 60 + epoch.minute;

  it.effect("turns on inside a window and off once the local clock leaves it", () =>
    Effect.gen(function* () {
      const settings = yield* Settings.ServerSettingsService;
      const seen = yield* Queue.unbounded<boolean>();
      yield* scheduledKeepAwake(settings).pipe(
        Stream.runForEach((value) => Queue.offer(seen, value)),
        Effect.forkScoped,
      );
      expect(yield* Queue.take(seen)).toBe(true);
      yield* TestClock.adjust("1 minute");
      expect(yield* Queue.size(seen)).toBe(0);
      yield* TestClock.adjust("1 minute");
      expect(yield* Queue.take(seen)).toBe(false);
    }).pipe(
      Effect.provide(
        Settings.layerTest({
          keepAwakeSchedule: [{ start: clock(epochMinute), end: clock(epochMinute + 2) }],
        }),
      ),
    ),
  );
});
