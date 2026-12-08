import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ProjectId, ProviderInstanceId, TaskGroupId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { createModelCapabilities } from "@t3tools/shared/model";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  dispatchedCommands,
  dispatchedSettingsPatches,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

// Its own file: the app's shell subscription outlives a test, and it must list this thread.
it("a model picked for an existing thread reaches the server before any message is sent", async () => {
  const stored = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  const thread = { ...threadWithHistory("thread-model-pick", 1), modelSelection: stored };
  const aliasThread = {
    ...threadWithHistory("thread-model-alias", 1),
    modelSelection: { ...stored, model: "gpt-5-codex" },
  };
  const otherProjectId = ProjectId.make("project-other");
  const taskGroupId = TaskGroupId.make("group-model-pick");
  const effortCapabilities = createModelCapabilities({
    optionDescriptors: [
      {
        id: "reasoningEffort",
        label: "Reasoning effort",
        type: "select",
        role: "reasoning",
        currentValue: "medium",
        options: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
          { id: "xhigh", label: "Extra High" },
        ],
      },
    ],
  });
  const codexProvider = {
    ...CODEX_PROVIDER,
    models: CODEX_PROVIDER.models.map((model) => ({
      ...model,
      capabilities: effortCapabilities,
    })),
  };
  using _environment = installFakeEnvironment([thread, aliasThread], {
    acceptCommands: true,
    extraProjects: [{ id: otherProjectId, title: "other" }],
    providers: [codexProvider],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("Answer 0 for thread-model-pick.")).toBeVisible();

  const modelSets = () =>
    dispatchedCommands().filter((command) => command.type === "thread.model-selection.set");

  await page.getByRole("button", { name: /^GPT-5\.4\b/ }).click();
  await page.getByRole("option", { name: /GPT-5\.5/ }).click();
  await vi.waitFor(() =>
    expect(modelSets()).toEqual([
      expect.objectContaining({
        threadId: thread.id,
        modelSelection: { instanceId: "codex", model: "gpt-5.5" },
      }),
    ]),
  );

  // A thread stored under an alias keeps its options when its canonical model is picked.
  await userEvent.keyboard("{Escape}");
  await router.navigate({ href: `/${ENVIRONMENT_ID}/${aliasThread.id}` });
  await expect.element(page.getByText("Answer 0 for thread-model-alias.")).toBeVisible();
  await page.getByRole("button", { name: /^GPT-5\.4\b/ }).click();
  await page.getByRole("option", { name: /GPT-5\.4/ }).click();
  await vi.waitFor(() =>
    expect(modelSets().at(-1)).toEqual(
      expect.objectContaining({ threadId: aliasThread.id, modelSelection: stored }),
    ),
  );
  // Mid-thread model picks never overwrite project, task-group, or global defaults.
  expect(dispatchedSettingsPatches()).toEqual([]);

  // Opening a new thread from a started thread uses the default model instead of carrying GPT-5.5.
  await userEvent.keyboard("{Escape}");
  await page
    .getByRole("button", { name: /New thread/i })
    .first()
    .click();
  await expect.element(page.getByRole("button", { name: /^GPT-5\.4\b/ })).toBeVisible();

  // Switching the model in a project's new thread saves only that project's default, not global.
  await page.getByRole("button", { name: /^GPT-5\.4\b/ }).click();
  await page.getByRole("option", { name: /GPT-5\.5/ }).click();
  await vi.waitFor(() =>
    expect(dispatchedSettingsPatches()).toEqual([
      {
        projectSettingsOverrides: {
          [PROJECT_ID]: {
            defaultModelSelection: { instanceId: "codex", model: "gpt-5.5" },
          },
        },
      },
    ]),
  );

  // Another project without its own override still follows the global/automatic default (GPT-5.4).
  await userEvent.keyboard("{Escape}");
  const switchDraftProject = async (title: string) => {
    const trigger = document.querySelector<HTMLElement>("[data-draft-project-trigger]");
    if (!trigger) throw new Error("The draft project picker did not render.");
    await userEvent.click(page.elementLocator(trigger));
    await page.getByRole("option", { name: title }).click();
  };
  await switchDraftProject("other");
  await expect.element(page.getByRole("button", { name: /^GPT-5\.4\b/ })).toBeVisible();

  // Returning to the original project still starts on its saved project default (GPT-5.5).
  await switchDraftProject("render");
  await expect.element(page.getByRole("button", { name: /^GPT-5\.5\b/ })).toBeVisible();

  // A new draft in a task group inherits the project's default, and switching updates only the task group.
  const groupDraftId = DraftId.make("draft-task-group");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), groupDraftId, {
      taskGroupId,
    });
  await router.navigate({ to: "/draft/$draftId", params: { draftId: groupDraftId } });
  await expect.element(page.getByRole("button", { name: /^GPT-5\.5\b/ })).toBeVisible();
  await page.getByRole("button", { name: /^GPT-5\.5\b/ }).click();
  await page.getByRole("option", { name: /GPT-5\.4/ }).click();
  await vi.waitFor(() =>
    expect(dispatchedSettingsPatches().at(-1)).toEqual({
      taskGroupDefaultModels: {
        [taskGroupId]: { instanceId: "codex", model: "gpt-5.4" },
      },
    }),
  );

  // Returning to the started thread and opening a normal project new thread still uses the project's GPT-5.5.
  await userEvent.keyboard("{Escape}");
  await router.navigate({ href: `/${ENVIRONMENT_ID}/${aliasThread.id}` });
  await expect.element(page.getByText("Answer 0 for thread-model-alias.")).toBeVisible();
  await page
    .getByRole("button", { name: /New thread/i })
    .first()
    .click();
  await expect.element(page.getByRole("button", { name: /^GPT-5\.5\b/ })).toBeVisible();

  // Changing reasoning effort remembers it per model across switches in the same project.
  await page.getByRole("button", { name: /^GPT-5\.5\b/ }).click();
  await page.getByRole("radio", { name: "Extra High" }).click();
  await vi.waitFor(() =>
    expect(dispatchedSettingsPatches().at(-1)).toEqual({
      projectSettingsOverrides: {
        [PROJECT_ID]: {
          defaultModelSelection: {
            instanceId: "codex",
            model: "gpt-5.5",
            options: [{ id: "reasoningEffort", value: "xhigh" }],
          },
        },
      },
      modelDefaultOptions: {
        codex: {
          "gpt-5.5": [{ id: "reasoningEffort", value: "xhigh" }],
        },
      },
    }),
  );

  await page.getByRole("option", { name: /GPT-5\.4/ }).click();
  await page.getByRole("radio", { name: "Low" }).click();
  await vi.waitFor(() =>
    expect(dispatchedSettingsPatches().at(-1)).toEqual({
      projectSettingsOverrides: {
        [PROJECT_ID]: {
          defaultModelSelection: {
            instanceId: "codex",
            model: "gpt-5.4",
            options: [{ id: "reasoningEffort", value: "low" }],
          },
        },
      },
      modelDefaultOptions: {
        codex: {
          "gpt-5.4": [{ id: "reasoningEffort", value: "low" }],
        },
      },
    }),
  );

  await page.getByRole("option", { name: /GPT-5\.5/ }).click();
  await expect
    .element(page.getByRole("radio", { name: "Extra High" }))
    .toHaveAttribute("aria-checked", "true");
  await vi.waitFor(() =>
    expect(dispatchedSettingsPatches().at(-1)).toEqual({
      projectSettingsOverrides: {
        [PROJECT_ID]: {
          defaultModelSelection: {
            instanceId: "codex",
            model: "gpt-5.5",
            options: [{ id: "reasoningEffort", value: "xhigh" }],
          },
        },
      },
    }),
  );

  await page.getByRole("option", { name: /GPT-5\.4/ }).click();
  await expect
    .element(page.getByRole("radio", { name: "Low" }))
    .toHaveAttribute("aria-checked", "true");

  // Changing reasoning effort on a started thread remembers it per model without changing the project default.
  await userEvent.keyboard("{Escape}");
  await router.navigate({ href: `/${ENVIRONMENT_ID}/${aliasThread.id}` });
  await expect.element(page.getByText("Answer 0 for thread-model-alias.")).toBeVisible();
  await page.getByRole("button", { name: /GPT-5\.4/ }).click();
  await page.getByRole("radio", { name: "High" }).click();
  await vi.waitFor(() =>
    expect(dispatchedSettingsPatches().at(-1)).toEqual({
      modelDefaultOptions: {
        codex: {
          "gpt-5.4": [{ id: "reasoningEffort", value: "high" }],
        },
      },
    }),
  );
});
