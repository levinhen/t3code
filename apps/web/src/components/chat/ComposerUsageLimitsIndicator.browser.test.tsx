import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";
import { ComposerUsageLimitsIndicator } from "./ComposerUsageLimitsIndicator";

const { useLimitRhythm } = vi.hoisted(() => ({ useLimitRhythm: vi.fn() }));
vi.mock(import("./useLimitRhythm"), () => ({ useLimitRhythm }));

const environmentId = EnvironmentId.make("environment-limits");

const instanceId = ProviderInstanceId.make("codex");
const checkedAt = "2026-12-07T11:59:00.000Z";
// Resets stay ahead of the real clock the composer reads, so the readings never expire.
const resetsAt = "2099-01-01T00:00:00.000Z";

const codex: ServerProvider = {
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
  usageLimits: {
    checkedAt,
    windows: [
      { id: "primary", kind: "session", label: "Session", usedPercent: 30, resetsAt },
      { id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 88, resetsAt },
    ],
  },
};

it("shows the tightest limit and every limit's details on hover", async () => {
  // Afternoons are six times as busy as mornings. By the clock a session 60% through at 30% used
  // is under pace, but its quiet morning holds a fifth of its usual work, so pace and forecast
  // both say it runs out: the last 70% takes 7 busy units, 1h 10m of afternoon.
  useLimitRhythm.mockReturnValue({
    timeZone: "UTC",
    weights: Array.from({ length: 168 }, (_, hour) => (hour % 24 >= 12 ? 6 : 1)),
  });
  using _timers = fakeTimers();
  vi.setSystemTime(new Date("2026-12-07T12:00:00.000Z"));
  await using screen = await render(
    <ComposerUsageLimitsIndicator
      environmentId={environmentId}
      providerInstanceId={instanceId}
      model={null}
      providers={[
        {
          ...codex,
          usageLimits: {
            checkedAt,
            windows: [
              {
                id: "primary",
                kind: "session",
                label: "Session",
                usedPercent: 30,
                resetsAt: "2026-12-07T14:00:00.000Z",
                windowDurationMins: 300,
              },
              {
                id: "secondary",
                kind: "weekly",
                label: "Weekly",
                usedPercent: 88,
                resetsAt: "2026-12-10T12:00:00.000Z",
                windowDurationMins: 7 * 24 * 60,
              },
            ],
          },
        },
      ]}
      sources={[]}
    />,
  );
  // Assert synchronously: expect.element polls on timers this test fakes.
  const trigger = screen.getByRole("button", { name: "Usage limits: Weekly 12% left" });
  expect(trigger.element().textContent).toBe("12%");

  await userEvent.hover(trigger);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  const session = page.getByRole("region", { name: "Session" }).element().textContent;
  expect(session).toContain("70% left");
  expect(session).toMatch(/Pace\s*Ahead of pace · 80% left would be on pace/);
  expect(session).toMatch(/Forecast\s*Runs out in 1h 10m/);
  expect(session).toMatch(/Resets.*in 2h 0m/);
  const weekly = page.getByRole("region", { name: "Weekly" }).element().textContent;
  expect(weekly).toContain("12% left");
  expect(weekly).toMatch(/Pace\s*Ahead of pace · 43% left would be on pace/);
  expect(weekly).toMatch(/Forecast\s*Runs out in 7h 38m/);
  expect(weekly).toMatch(/Resets.*in 3d 0h/);
  expect(useLimitRhythm).toHaveBeenCalledWith(environmentId);
  expect(
    page
      .getByText(
        "Pace and forecasts follow the hours you usually work, learned from the last 8 weeks.",
      )
      .element(),
  ).toBeTruthy();
  expect(page.getByRole("link", { name: "Open usage" }).element()).toBeTruthy();
});

it("renders nothing for a provider without readable limits", async () => {
  await using screen = await render(
    <ComposerUsageLimitsIndicator
      environmentId={environmentId}
      providerInstanceId={instanceId}
      model={null}
      providers={[{ ...codex, usageLimits: { checkedAt, windows: [] } }]}
      sources={[]}
    />,
  );
  expect(screen.container.querySelector("[data-composer-usage-limits]")).toBeNull();
});
