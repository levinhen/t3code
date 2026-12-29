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

const RELEASE_FILE = `const { workflow, agent } = T3;

workflow(
  "release",
  { version: 2, payload: T3.Tick, triggers: [T3.every("1 hour")], concurrency: 1 },
  Effect.fn(function* () {
    yield* agent("ship", { brief: "Ship it." });
  }),
);
`;

it("edits a workflow's options in a form under its card and saves them into its file", async () => {
  await page.viewport(1400, 900);
  using _environment = installFakeEnvironment([], { settings: { workflowsEnabled: true } });
  using _runs = answerRpc(WS_METHODS.workflowsSubscribe, () =>
    Stream.make({
      workflows: [{ name: "release", version: 2, triggers: ["every 1 hour"], payload: {} }],
      runs: [],
      questions: [],
    }),
  );
  using _files = answerRpc(WS_METHODS.workflowsGetDefinition, () =>
    Effect.succeed({
      directory: "/home/me/.t3/workflows",
      single: false,
      files: [{ name: "release.ts", source: RELEASE_FILE, workflows: ["release@2"], problems: [] }],
      problems: [],
      revision: 1,
      problem: null,
    }),
  );
  const saves: Array<unknown> = [];
  using _save = answerRpc(WS_METHODS.workflowsSaveDefinition, (input: never) => {
    saves.push(input);
    return Effect.succeed({ changed: true, problems: [] });
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/workflows"] }));
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });

  const edit = screen.getByRole("button", { name: "Edit", exact: true });
  await edit.click();
  const form = page.getByRole("region", { name: "Edit release" });
  await expect.element(edit).toHaveAttribute("aria-expanded", "true");
  const concurrency = form.getByRole("group", { name: "Concurrency" }).getByRole("spinbutton");
  await concurrency.fill("3");

  // Folding the card over an unsaved change asks first, and saying no keeps the draft.
  await edit.click();
  const confirm = page.getByRole("alertdialog");
  await expect.element(confirm.getByText(/Leave without saving\?/)).toBeVisible();
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(confirm).not.toBeInTheDocument();
  await expect.element(concurrency).toHaveValue(3);

  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect.element(form).not.toBeInTheDocument();
  expect(saves).toEqual([
    { name: "release.ts", source: RELEASE_FILE.replace("concurrency: 1", "concurrency: 3") },
  ]);
  expect(router.state.location.search).not.toHaveProperty("edit");
  await expect.element(edit).toHaveAttribute("aria-expanded", "false");
});
