import { createMemoryHistory } from "@tanstack/react-router";
import type { Design, DesignCreateInput, DesignsSnapshot } from "@t3tools/contracts/designs";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// The routes load these lazily, and their first transform takes longer than a test may.
import "~/components/ChatView";
import "~/components/design/DesignBoardCanvas";
import "~/components/design/DesignCanvas";
import "~/components/design/DesignHandoff";
import "~/components/design/DesignPage";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  answerRpc,
  dispatchedCommands,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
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

const AT = "2026-03-17T19:12:28.000Z";

it("keeps /design and its draft in the same conversation when switching between it and a board", async () => {
  await page.viewport(1280, 800);
  const current = threadWithHistory("thread-current", 1);
  const organizer = threadWithHistory("thread-organizer", 1);
  const sub = {
    ...threadWithHistory("thread-login", 1),
    providerSubagentOf: organizer.id,
    olderSettled: true as const,
  };
  const designs: DesignsSnapshot = {
    designs: [
      {
        threadId: sub.id,
        folder: "design/reading/login",
        originThreadId: null,
        steps: [
          { _tag: "Round", round: 1, from: "brief", letters: [], words: "" },
          { _tag: "Pick", round: 1, letter: "B" },
        ],
        createdAt: AT,
      },
    ],
    boards: [
      {
        threadId: organizer.id,
        title: "Reading",
        folder: "design/reading",
        screens: [
          {
            name: "Login",
            purpose: "Sign in with a phone number",
            folder: "design/reading/login",
            threadId: sub.id,
          },
        ],
        lead: "Login",
        createdAt: AT,
      },
    ],
  };
  using _environment = installFakeEnvironment([organizer, sub, current], { acceptCommands: true });
  const createdDesign = Promise.withResolvers<Design>();
  using _designs = answerRpc(WS_METHODS.designsSubscribe, () =>
    Stream.concat(
      Stream.succeed(designs),
      Stream.concat(
        Stream.fromEffect(
          Effect.promise(async () => ({
            ...designs,
            designs: [await createdDesign.promise, ...designs.designs],
          })),
        ),
        Stream.never,
      ),
    ),
  );
  using _create = answerRpc(WS_METHODS.designsCreate, (input: DesignCreateInput) =>
    Effect.sync(() => {
      const created: Design = {
        threadId: input.threadId,
        folder: `design/${input.name}`,
        ...(input.title === undefined ? {} : { title: input.title }),
        originThreadId: null,
        steps: [
          { _tag: "Round", round: 1, from: "brief", letters: [], words: "" },
          { _tag: "Pick", round: 1, letter: "A" },
        ],
        createdAt: "2026-03-17T20:00:00.000Z",
      };
      createdDesign.resolve(created);
      return created;
    }),
  );
  using _addStep = answerRpc(WS_METHODS.designsAddStep, () =>
    Effect.promise(() => createdDesign.promise),
  );
  const contents = "<!doctype html><title>Pricing</title><p>Plans</p>";
  using _readFile = answerRpc(
    WS_METHODS.projectsReadFile,
    ({ relativePath }: { relativePath: string }) =>
      Effect.succeed({ relativePath, contents, byteLength: contents.length, truncated: false }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${current.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  const openThread = (threadId: typeof current.id) =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId },
    });
  const sidebarToggle = page.getByRole("button", { name: "Toggle main sidebar" }).last();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("Answer 0 for thread-current.")).toBeVisible();
  await expect.element(sidebarToggle).toHaveAttribute("aria-pressed", "true");

  await userEvent.click(editor);
  await cdp().send("Input.insertText", { text: "/design Pricing plans" });
  await userEvent.keyboard("{Enter}");

  await expect.element(page.getByRole("heading", { name: "Pricing plans" })).toBeVisible();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${current.id}`);
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "message.dispatch", threadId: current.id }),
    ),
  );

  await expect.element(sidebarToggle).toHaveAttribute("aria-pressed", "false");
  await userEvent.click(sidebarToggle);
  await expect.element(sidebarToggle).toHaveAttribute("aria-pressed", "true");

  await openThread(organizer.id);
  // The screen must still load when its completed sub has left the thread list.
  await expect.element(page.getByText("From 1B")).toBeVisible();
  await expect.element(page.getByText("Login · Round 1")).toBeVisible();
  await expect.element(sidebarToggle).toHaveAttribute("aria-pressed", "false");

  await openThread(current.id);
  await expect.element(page.getByRole("heading", { name: "Pricing plans" })).toBeVisible();
  await expect.element(sidebarToggle).toHaveAttribute("aria-pressed", "true");

  await userEvent.click(page.getByRole("button", { name: "Have an agent build it" }));
  await expect
    .element(
      page.getByText("All of this goes into this thread's composer, for you to change and send."),
    )
    .toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Start building" }));
  await expect.element(page.getByRole("button", { name: "Design page" })).toBeVisible();
  await vi.waitFor(() =>
    expect(editor.element().textContent).toContain("design/pricing-plans/design.html"),
  );
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${current.id}`);
  await openThread(organizer.id);
  await openThread(current.id);
  await vi.waitFor(() =>
    expect(editor.element().textContent).toContain(
      "Build this design in the project: Pricing plans",
    ),
  );
  await userEvent.click(page.getByRole("button", { name: "Design page" }));
  await expect.element(sidebarToggle).toHaveAttribute("aria-pressed", "true");

  localStorage.removeItem("design_thread_views");
  localStorage.removeItem("design_canvas_sidebar_open_threads");
});
