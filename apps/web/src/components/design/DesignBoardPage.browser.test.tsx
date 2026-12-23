import { createMemoryHistory } from "@tanstack/react-router";
import { type DesignsSnapshot, WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The routes load these lazily, and their first transform takes longer than a test may.
import "~/components/ChatView";
import "~/components/design/DesignBoardCanvas";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  answerRpc,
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

it("shows a screen whose sub is done and left out of the thread list", async () => {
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
  using _environment = installFakeEnvironment([organizer, sub]);
  using _designs = answerRpc(WS_METHODS.designsSubscribe, () =>
    Stream.concat(Stream.succeed(designs), Stream.never),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${organizer.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  // The chosen page and the round it came from; without its thread the screen is an empty place.
  await expect.element(page.getByText("From 1B")).toBeVisible();
  await expect.element(page.getByText("Login · Round 1")).toBeVisible();
});
