import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ComposerUsageLimitsIndicator } from "./ComposerUsageLimitsIndicator";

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

it("shows the tightest limit and opens every limit row", async () => {
  await using screen = await render(
    <ComposerUsageLimitsIndicator
      environmentId={EnvironmentId.make("local")}
      providerInstanceId={instanceId}
      model={null}
      providers={[codex]}
      sources={[]}
    />,
  );
  const trigger = screen.getByRole("button", { name: "Usage limits: Weekly 12% left" });
  await expect.element(trigger).toHaveTextContent("12%");

  await userEvent.click(trigger);
  await expect.element(page.getByRole("link", { name: "Session: 70% left" })).toBeVisible();
  await expect.element(page.getByRole("link", { name: "Weekly: 12% left" })).toBeVisible();
});

it("renders nothing for a provider without readable limits", async () => {
  await using screen = await render(
    <ComposerUsageLimitsIndicator
      environmentId={EnvironmentId.make("local")}
      providerInstanceId={instanceId}
      model={null}
      providers={[{ ...codex, usageLimits: { checkedAt, windows: [] } }]}
      sources={[]}
    />,
  );
  expect(screen.container.querySelector("[data-composer-usage-limits]")).toBeNull();
});
