import { enumerateHourStarts, formatHourShort, makeWindow } from "@t3tools/shared/usageFormat";
import { describe, expect, it } from "vite-plus/test";

import { breakdownHourLabel } from "./usageBreakdown";

describe("breakdownHourLabel", () => {
  it("dates the repeated wall hour on either side of a spring-forward day", () => {
    const window = {
      ...makeWindow(1, new Date("2026-03-08T14:30:00Z"), "hour"),
      timeZone: "America/New_York",
    };
    const hours = enumerateHourStarts(window.sinceTime ?? "", window.untilTime ?? "");
    const first = hours[0] ?? "";
    const last = hours.at(-1) ?? "";
    expect([first, last]).toEqual(["2026-03-07T14:30:00.000Z", "2026-03-08T13:30:00.000Z"]);

    expect(breakdownHourLabel(first, hours, window.timeZone, true)).toBe("Mar 7, 9 AM");
    expect(breakdownHourLabel(last, hours, window.timeZone, true)).toBe("Mar 8, 9 AM");
    expect(breakdownHourLabel(hours[1] ?? "", hours, window.timeZone, true)).toBe("10 AM");
  });

  it("keeps hour-only labels when the window's ends differ", () => {
    const window = {
      ...makeWindow(1, new Date("2026-03-10T14:30:00Z"), "hour"),
      timeZone: "America/New_York",
    };
    const hours = enumerateHourStarts(window.sinceTime ?? "", window.untilTime ?? "");
    expect(hours.map((hour) => breakdownHourLabel(hour, hours, window.timeZone, true))).toEqual(
      hours.map((hour) => formatHourShort(hour, window.timeZone, true)),
    );
  });
});
