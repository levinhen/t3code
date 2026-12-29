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

it("starts a run from a workflow's card with what its form says, then opens that run", async () => {
  await page.viewport(1400, 900);
  using _environment = installFakeEnvironment([], { settings: { workflowsEnabled: true } });
  using _runs = answerRpc(WS_METHODS.workflowsSubscribe, () =>
    Stream.make({
      workflows: [
        {
          name: "release",
          version: 2,
          triggers: ["daily at 09:00 on Mon, Fri", "webhook github"],
          payload: {
            type: "object",
            properties: {
              name: { type: "string" },
              channel: { type: "string", enum: ["stable", "beta"] },
              dryRun: { type: "boolean" },
              notes: { anyOf: [{ type: "string" }, { type: "null" }] },
            },
            required: ["name", "channel", "dryRun"],
          },
        },
      ],
      runs: [],
      questions: [],
    }),
  );
  using _files = answerRpc(WS_METHODS.workflowsGetDefinition, () =>
    Effect.succeed({
      directory: "/home/me/.t3/workflows",
      single: false,
      files: [{ name: "release.ts", source: "", workflows: ["release@2"], problems: [] }],
      problems: [],
      revision: 1,
      problem: null,
    }),
  );
  using _hooks = answerRpc(WS_METHODS.workflowsHooks, () =>
    Effect.succeed({
      hooks: [{ workflow: "release", name: "github", path: "/api/hooks/release-github/secret" }],
    }),
  );
  const starts: Array<unknown> = [];
  using _start = answerRpc(WS_METHODS.workflowsStart, (input: never) => {
    starts.push(input);
    return Effect.succeed({ runId: "run-1" });
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/workflows"] }));
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });

  // With nothing run yet, the page opens on the workflows themselves.
  await expect.element(screen.getByText("v2 · release.ts")).toBeVisible();
  await expect.element(screen.getByText("09:00 on Mon, Fri")).toBeVisible();
  await expect.element(screen.getByText(/\/api\/hooks\/release-github\/••••••$/)).toBeVisible();
  await expect.element(screen.getByText("secret")).not.toBeInTheDocument();

  await screen.getByRole("button", { name: "Run", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: /^name/ }).fill("0.9.4");
  await dialog.getByRole("switch", { name: /^dryRun/ }).click();
  await dialog.getByRole("button", { name: "Run", exact: true }).click();

  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(starts).toEqual([
    {
      workflow: "release",
      input: { name: "0.9.4", channel: "stable", dryRun: true },
      idempotencyKey: expect.any(String),
    },
  ]);
  expect(router.state.location.search).toMatchObject({ show: "runs", run: "run-1" });
});
