import { createMemoryHistory } from "@tanstack/react-router";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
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

it("groups workflows under their project folder, each named inside it", async () => {
  await page.viewport(1400, 900);
  using _environment = installFakeEnvironment([], { settings: { workflowsEnabled: true } });
  using _runs = answerRpc(WS_METHODS.workflowsSubscribe, () =>
    Stream.make({
      workflows: [
        { name: "nightly", version: 1, triggers: [] },
        { name: "app/release", version: 1, triggers: [] },
        { name: "other/release", version: 1, triggers: [] },
      ],
      runs: [],
      questions: [],
    }),
  );
  using _files = answerRpc(WS_METHODS.workflowsGetDefinition, () =>
    Effect.succeed({
      directory: "/home/me/.t3/workflows",
      single: false,
      files: [],
      problems: [],
      revision: 1,
      problem: null,
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/workflows"] }));
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });

  await expect.element(screen.getByRole("heading", { name: "Not tied to a project" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "app" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "other" })).toBeVisible();
  // Inside a folder a workflow is named by what a person wrote, and both folders have a release.
  expect(screen.getByText("release", { exact: true }).elements()).toHaveLength(2);
  await expect.element(screen.getByText("app/release")).not.toBeInTheDocument();
});
