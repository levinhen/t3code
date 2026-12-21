import { describe, expect, it } from "vite-plus/test";

import { paceOf, paceRemainingPercent } from "./usageLimits.ts";
import { paceRhythm, projectLimit } from "./usagePace.ts";

// Busy only on weekdays from 9:00 to 18:00.
const officeHours = paceRhythm({
  timeZone: "UTC",
  activeDays: 20,
  hours: Array.from({ length: 168 }, (_, at) => (at < 120 && at % 24 >= 9 && at % 24 < 18 ? 8 : 0)),
});

// A week from Monday 00:00; Wednesday noon has 21 of its 45 office hours behind it.
const week = {
  id: "weekly",
  kind: "weekly",
  label: "Weekly",
  resetsAt: "2026-12-14T00:00:00.000Z",
  windowDurationMins: 7 * 24 * 60,
} as const;
const wednesdayNoon = Date.parse("2026-12-09T12:00:00.000Z");

describe("projectLimit", () => {
  it("projects the share used by the reset at the rate per usual hour so far", () => {
    // By the clock 40% in 2.5 of 7 days would run out; by office hours it lands near 89%.
    expect(projectLimit({ ...week, usedPercent: 40 }, wednesdayNoon, officeHours)).toEqual({
      kind: "atReset",
      usedPercent: 89,
    });
    expect(projectLimit({ ...week, usedPercent: 40 }, wednesdayNoon, null)).toMatchObject({
      kind: "runsOut",
    });
  });

  it("says when the window runs out, counting quiet hours as a twentieth of busy ones", () => {
    // 60% took 22.95 weighted hours, so the last 40% takes 15.3: the rest of Wednesday's office
    // hours, Wednesday night and Thursday morning (0.75), then 8.55 hours from Thursday 9:00.
    const projection = projectLimit({ ...week, usedPercent: 60 }, wednesdayNoon, officeHours);
    expect(projection?.kind === "runsOut" ? projection.at : 0).toBeCloseTo(
      Date.parse("2026-12-10T17:33:00.000Z"),
      -3,
    );
  });

  it("carries the clock rate forward without a rhythm", () => {
    // 60% in 2.5 days runs out after 1⅔ more.
    const projection = projectLimit({ ...week, usedPercent: 60 }, wednesdayNoon, null);
    expect(projection?.kind === "runsOut" ? projection.at : 0).toBeCloseTo(
      Date.parse("2026-12-11T04:00:00.000Z"),
      -3,
    );
  });

  it("waits for a tenth of the expected work and skips spent or unclocked windows", () => {
    const mondayTen = Date.parse("2026-12-07T10:00:00.000Z");
    expect(projectLimit({ ...week, usedPercent: 5 }, mondayTen, officeHours)).toBeNull();
    expect(projectLimit({ ...week, usedPercent: 100 }, wednesdayNoon, officeHours)).toBeNull();
    const { id, kind, label, resetsAt } = week;
    expect(
      projectLimit({ id, kind, label, resetsAt, usedPercent: 30 }, wednesdayNoon, officeHours),
    ).toBeNull();
  });
});

describe("pace", () => {
  it("judges pace by the same share as the forecast", () => {
    // Thursday 18:00 has 36 of 45 office hours (and 2.7 weighted quiet ones) behind it.
    const thursdayEvening = Date.parse("2026-12-10T18:00:00.000Z");
    const window = { ...week, usedPercent: 65 };
    expect(paceRemainingPercent(window, thursdayEvening, officeHours)).toBe(24);
    expect(paceOf(window, thursdayEvening, officeHours)).toBe("under");
    expect(projectLimit(window, thursdayEvening, officeHours)).toEqual({
      kind: "atReset",
      usedPercent: 86,
    });
    // By the clock 3¾ of 7 days are gone, so the same 65% is ahead of pace.
    expect(paceRemainingPercent(window, thursdayEvening)).toBe(46);
    expect(paceOf(window, thursdayEvening)).toBe("ahead");
  });
});

describe("paceRhythm", () => {
  it("waits for a week of turns", () => {
    const hours = Array.from({ length: 168 }, () => 1);
    expect(paceRhythm({ timeZone: "UTC", activeDays: 6, hours })).toBeNull();
    expect(paceRhythm({ timeZone: "UTC", activeDays: 7, hours: hours.map(() => 0) })).toBeNull();
  });

  it("spreads one day's burst over the same hour of every weekday", () => {
    const tuesdayTen = Array.from({ length: 168 }, (_, at) => (at === 24 + 10 ? 50 : 0));
    const rhythm = paceRhythm({ timeZone: "UTC", activeDays: 7, hours: tuesdayTen });
    const weights = rhythm?.weights ?? [];
    // Quiet hours, the weekend's included, count a twentieth of the busiest.
    expect([weights[10], weights[24 + 10], weights[4 * 24 + 10], weights[5 * 24 + 10]]).toEqual([
      10, 10, 10, 0.5,
    ]);
  });
});
