import { createMemoryHistory } from "@tanstack/react-router";
import { WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { answerRpc, installFakeEnvironment, type FakeDriver } from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// The socket is the only fake layer.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

// Its own file: an earlier test in the same file leaves the runs it loaded behind.
it("shows neither view until it knows whether any runs exist", async () => {
  await page.viewport(1400, 900);
  using _environment = installFakeEnvironment([], { settings: { workflowsEnabled: true } });
  using _runs = answerRpc(WS_METHODS.workflowsSubscribe, () => Stream.never);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/workflows"] }));
  await router.load();
  // The app root brings its own router.
  await using screen = await render(<AppRoot router={router} />, { router: false });

  await expect.element(screen.getByRole("button", { name: "New", exact: true })).toBeVisible();
  await expect.element(screen.getByText("Loading workflow runs…")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Runs", exact: true }))
    .toHaveAttribute("aria-pressed", "false");
  await expect
    .element(screen.getByRole("button", { name: "Workflows", exact: true }))
    .toHaveAttribute("aria-pressed", "false");
});
