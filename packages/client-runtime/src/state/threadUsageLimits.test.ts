import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  limitRhythm,
  officeHoursRhythm,
  projectLimit,
  tightestThreadLimit,
} from "./threadUsageLimits.ts";

const now = Date.parse("2026-12-07T12:00:00.000Z");
const checkedAt = "2026-12-07T11:59:00.000Z";
const instanceId = ProviderInstanceId.make("codex");

function codexWith(usageLimits: ServerProviderUsageLimits): ServerProvider {
  return {
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}

describe("tightestThreadLimit", () => {
  it("picks the window with the least room left", () => {
    const provider = codexWith({
      checkedAt,
      windows: [
        {
          id: "primary",
          kind: "session",
          label: "Session",
          usedPercent: 30,
          resetsAt: "2026-12-07T14:00:00.000Z",
        },
        {
          id: "secondary",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 85,
          resetsAt: "2026-12-10T00:00:00.000Z",
        },
      ],
    });
    expect(tightestThreadLimit(instanceId, null, [provider], [], now)).toEqual({
      label: "Weekly",
      left: 15,
    });
  });

  it("reads only the Antigravity pool that meters the selected model", () => {
    const agyId = ProviderInstanceId.make("antigravity");
    const agy: ServerProvider = {
      ...codexWith({
        checkedAt,
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini Models · 5-hour",
            usedPercent: 100,
            resetsAt: "2026-12-07T14:00:00.000Z",
          },
          {
            id: "3p-weekly",
            kind: "weekly",
            label: "Claude and GPT models · Weekly",
            usedPercent: 40,
            resetsAt: "2026-12-10T00:00:00.000Z",
          },
        ],
      }),
      instanceId: agyId,
      driver: ProviderDriverKind.make("antigravity"),
    };
    expect(tightestThreadLimit(agyId, "claude-opus-5-5", [agy], [], now)).toEqual({
      label: "Claude and GPT models · Weekly",
      left: 60,
    });
    expect(tightestThreadLimit(agyId, "gemini-4-neon", [agy], [], now)).toEqual({
      label: "Gemini Models · 5-hour",
      left: 0,
    });
  });

  it("shows nothing when the provider reports no readable limits", () => {
    const provider = codexWith({
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported", message: "Sign in to see limits." },
    });
    expect(tightestThreadLimit(instanceId, null, [provider], [], now)).toBeNull();
    expect(tightestThreadLimit(null, null, [provider], [], now)).toBeNull();
  });
});

describe("projectLimit", () => {
  const officeHours = officeHoursRhythm("UTC");
  // A week from Monday 00:00; Wednesday noon has 21 of its 45 office hours behind it.
  const week = {
    id: "weekly",
    kind: "weekly",
    label: "Weekly",
    resetsAt: "2026-12-14T00:00:00.000Z",
    windowDurationMins: 7 * 24 * 60,
  } as const;
  const wednesdayNoon = Date.parse("2026-12-09T12:00:00.000Z");

  it("projects the share used by the reset at the rate per office hour so far", () => {
    // By the clock 40% in 2.5 of 7 days would run out; by office hours it lands near 89%.
    expect(projectLimit({ ...week, usedPercent: 40 }, wednesdayNoon, officeHours)).toEqual({
      kind: "atReset",
      usedPercent: 89,
    });
  });

  it("says when the window runs out, counting quiet hours as a twentieth of office hours", () => {
    // 60% took 22.95 weighted hours, so the last 40% takes 15.3: the rest of Wednesday's office
    // hours, Wednesday night and Thursday morning (0.75), then 8.55 hours from Thursday 9:00.
    const projection = projectLimit({ ...week, usedPercent: 60 }, wednesdayNoon, officeHours);
    expect(projection?.kind).toBe("runsOut");
    expect(projection?.kind === "runsOut" ? projection.at : 0).toBeCloseTo(
      Date.parse("2026-12-10T17:33:00.000Z"),
      -3,
    );
  });

  it("follows the hours the user actually works", () => {
    // Evenings only: a session from 18:00 to 23:00 at 50% by 21:00 has 1.1 of 3.1 busy hours
    // behind it, so it runs out 1.1 busy hours later.
    const evenings = Array.from({ length: 168 }, (_, hour) => (hour % 24 >= 20 ? 100 : 0));
    const rhythm = limitRhythm(
      { timeZone: "UTC", overall: { activeDays: 9, hours: evenings }, drivers: {} },
      "codex",
    );
    const session = {
      id: "session",
      kind: "session",
      label: "Session",
      resetsAt: "2026-12-07T23:00:00.000Z",
      windowDurationMins: 300,
      usedPercent: 50,
    } as const;
    const projection = projectLimit(session, Date.parse("2026-12-07T21:00:00.000Z"), rhythm);
    expect(projection?.kind === "runsOut" ? projection.at : 0).toBeCloseTo(
      Date.parse("2026-12-07T22:06:00.000Z"),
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

describe("limitRhythm", () => {
  // Busy at one hour of every weekday.
  const busy = (hourOfDay: number) =>
    Array.from({ length: 168 }, (_, at) => (at < 120 && at % 24 === hourOfDay ? 40 : 0));

  it("uses the driver's own week of history, then every provider's, then office hours", () => {
    const rhythm = {
      timeZone: "Asia/Shanghai",
      overall: { activeDays: 12, hours: busy(1) },
      drivers: {
        codex: { activeDays: 7, hours: busy(2) },
        claudeAgent: { activeDays: 5, hours: busy(3) },
      },
    };
    const codex = limitRhythm(rhythm, "codex");
    expect(codex).toMatchObject({ timeZone: "Asia/Shanghai", learned: true });
    // Quiet hours, the weekend's included, count a twentieth of the busiest.
    expect([codex.weights[2], codex.weights[1], codex.weights[5 * 24 + 2]]).toEqual([40, 2, 2]);
    expect(limitRhythm(rhythm, "claudeAgent").weights[1]).toBe(40);
    expect(limitRhythm(rhythm, null).weights[1]).toBe(40);
    expect(
      limitRhythm({ ...rhythm, overall: { activeDays: 6, hours: busy(1) } }, "claudeAgent"),
    ).toEqual(officeHoursRhythm("Asia/Shanghai"));
  });

  it("spreads one day's burst over the same hour of every weekday", () => {
    const tuesdayTen = Array.from({ length: 168 }, (_, at) => (at === 24 + 10 ? 50 : 0));
    const { weights } = limitRhythm(
      { timeZone: "UTC", overall: { activeDays: 7, hours: tuesdayTen }, drivers: {} },
      null,
    );
    expect([weights[10], weights[24 + 10], weights[4 * 24 + 10], weights[5 * 24 + 10]]).toEqual([
      10, 10, 10, 0.5,
    ]);
  });
});
