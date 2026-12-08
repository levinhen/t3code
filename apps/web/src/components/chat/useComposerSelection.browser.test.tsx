import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  TaskGroupId,
  ThreadId,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const mocks = vi.hoisted(() => ({
  setModelSelection: null as ((value: unknown) => Promise<AtomCommandResult<void, unknown>>) | null,
  updateSettings: null as ((value: unknown) => Promise<AtomCommandResult<void, unknown>>) | null,
  canWriteSettings: true,
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() => (value: unknown) => mocks.setModelSelection?.(value)) as never,
}));

vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => (value: unknown) =>
    mocks.updateSettings?.(value) ?? Promise.resolve(AsyncResult.success(undefined))) as never,
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => mocks.canWriteSettings,
}));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  readProject: () => null,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: ((envId: string) => serverConfigAtom(envId)) as never,
    },
  };
});

vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      threadShellAtom: ((ref: { threadId: string }) => shellAtom(ref.threadId)) as never,
    },
  };
});

import { render } from "../../../test/render";
import {
  DraftId,
  deriveEffectiveComposerModelState,
  queuedRunEditDraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { useComposerSelection } from "./useComposerSelection";

// Kept alive so a shell set before the hook mounts is still there when it saves a pick.
const shellAtom = Atom.family((_threadId: string) => Atom.make<unknown>(null).pipe(Atom.keepAlive));
const serverConfigAtom = Atom.family((_envId: string) =>
  Atom.make<ServerConfig | null>(null).pipe(Atom.keepAlive),
);

function setup() {
  useComposerDraftStore.getState().clearStickyModelSelection();
  mocks.canWriteSettings = true;
  const setModelSelection = vi.fn<(value: unknown) => Promise<AtomCommandResult<void, unknown>>>();
  const updateSettings = vi.fn<(value: unknown) => Promise<AtomCommandResult<void, unknown>>>(
    async () => AsyncResult.success(undefined),
  );
  mocks.setModelSelection = setModelSelection;
  mocks.updateSettings = updateSettings;
  appAtomRegistry.set(serverConfigAtom(environmentId), {
    providers,
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [cursor]: { driver: ProviderDriverKind.make("cursor"), enabled: true },
      },
    },
  } as ServerConfig);
  return { setModelSelection, updateSettings };
}

const environmentId = EnvironmentId.make("environment-local");
const cursor = ProviderInstanceId.make("cursor");
const stored = createModelSelection(cursor, "claude-opus-5-5", [{ id: "effort", value: "medium" }]);

const providers: ReadonlyArray<ServerProvider> = [
  {
    instanceId: cursor,
    driver: ProviderDriverKind.make("cursor"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [{ slug: "auto-smart", name: "Auto", isCustom: false, capabilities: {} }],
    slashCommands: [],
    skills: [],
  },
];

// The hook reads only the thread's identity and stored selection.
function cursorThread(id: string) {
  return { environmentId, id: ThreadId.make(id), modelSelection: stored } as EnvironmentThreadShell;
}

function Picker(props: {
  thread: EnvironmentThreadShell;
  runtime: Parameters<typeof useComposerSelection>[0]["activeRuntime"];
  model?: string;
  draftTarget?: Parameters<typeof useComposerSelection>[0]["composerDraftTarget"];
  isLocalDraftThread?: boolean;
  activeProjectId?: ProjectId | null;
  activeTaskGroupId?: TaskGroupId | null;
  persistAsDefault?: boolean;
  settings?: typeof DEFAULT_UNIFIED_SETTINGS;
}) {
  const { onProviderModelSelectStable } = useComposerSelection({
    environmentId,
    activeProjectId: props.activeProjectId ?? null,
    activeTaskGroupId: props.activeTaskGroupId ?? null,
    composerDraftTarget: props.draftTarget ?? scopeThreadRef(environmentId, props.thread.id),
    draftThread: null,
    activeThread: props.thread,
    activeRuntime: props.runtime,
    activeProjectSettings: { settings: { newWorktreesStartFromOrigin: false } },
    settings: props.settings ?? DEFAULT_UNIFIED_SETTINGS,
    providerStatuses: providers,
    lockedProvider: null,
    supportsProviderSwitchingViaHandoff: true,
    multipleModelSelections: null,
    runtimeMode: "full-access",
    isLocalDraftThread: props.isLocalDraftThread ?? false,
    canOverrideServerThreadEnvMode: false,
    setPendingServerThreadEnvModeEntry: () => {},
    setPendingServerThreadStartFromOriginByThreadId: () => {},
    scheduleComposerFocus: () => {},
  });
  return (
    <button
      type="button"
      onClick={() =>
        onProviderModelSelectStable(
          cursor,
          props.model ?? stored.model,
          props.persistAsDefault === undefined
            ? undefined
            : { persistAsDefault: props.persistAsDefault },
        )
      }
    >
      Pick the model
    </button>
  );
}

it("keeps a Cursor thread's stored model and options when the user re-picks its unavailable row", async () => {
  setup();
  const thread = cursorThread("thread-cursor");
  await using _screen = await render(<Picker thread={thread} runtime={null} />);
  await page.getByRole("button", { name: "Pick the model" }).click();

  await vi.waitFor(() => {
    const draft = useComposerDraftStore
      .getState()
      .getComposerDraft(scopeThreadRef(environmentId, thread.id));
    expect(draft?.modelSelectionByProvider[cursor] ?? thread.modelSelection).toEqual(stored);
  });
});

it("switches back to the thread's stored model while the session runs on another instance", async () => {
  setup();
  const thread = cursorThread("thread-cursor-handoff");
  const runtime = { providerInstanceId: ProviderInstanceId.make("codex") } as Parameters<
    typeof useComposerSelection
  >[0]["activeRuntime"];
  await using _screen = await render(<Picker thread={thread} runtime={runtime} />);
  await page.getByRole("button", { name: "Pick the model" }).click();

  await vi.waitFor(() => {
    const draft = useComposerDraftStore
      .getState()
      .getComposerDraft(scopeThreadRef(environmentId, thread.id));
    expect(draft?.activeProvider).toBe(cursor);
    expect(
      deriveEffectiveComposerModelState({
        draft,
        threadStarted: true,
        providers,
        selectedProvider: ProviderDriverKind.make("cursor"),
        selectedInstanceId: cursor,
        threadModelSelection: thread.modelSelection,
        projectModelSelection: null,
        settings: DEFAULT_UNIFIED_SETTINGS,
      }),
    ).toEqual({ selectedModel: stored.model, modelOptions: { [cursor]: stored.options } });
  });
});

it("saves a re-picked model again when its first save failed", async () => {
  const { setModelSelection } = setup();
  setModelSelection
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("offline"))))
    .mockResolvedValue(AsyncResult.success(undefined));
  const thread = cursorThread("thread-cursor-retry");
  appAtomRegistry.set(shellAtom(thread.id), thread);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker thread={thread} runtime={null} model="auto-smart" />
    </AppAtomRegistryProvider>,
  );
  const pick = page.getByRole("button", { name: "Pick the model" });
  await pick.click();
  await vi.waitFor(() => expect(setModelSelection).toHaveBeenCalledTimes(1));
  await pick.click();

  const autoSave = expect.objectContaining({
    input: {
      threadId: thread.id,
      modelSelection: expect.objectContaining({ instanceId: cursor, model: "auto-smart" }),
    },
  });
  await vi.waitFor(() => expect(setModelSelection.mock.calls).toEqual([[autoSave], [autoSave]]));
});

it("saves a pick of a seeded model the started thread does not show", async () => {
  const { setModelSelection } = setup();
  setModelSelection.mockResolvedValue(AsyncResult.success(undefined));
  const thread = cursorThread("thread-cursor-seeded");
  appAtomRegistry.set(shellAtom(thread.id), thread);
  useComposerDraftStore
    .getState()
    .setModelSelection(
      scopeThreadRef(environmentId, thread.id),
      createModelSelection(cursor, "auto-smart"),
    );
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker thread={thread} runtime={null} model="auto-smart" />
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();

  await vi.waitFor(() =>
    expect(setModelSelection).toHaveBeenCalledWith(
      expect.objectContaining({
        input: {
          threadId: thread.id,
          modelSelection: expect.objectContaining({ instanceId: cursor, model: "auto-smart" }),
        },
      }),
    ),
  );
});

it("keeps a queued edit's model pick in its own draft", async () => {
  const { setModelSelection } = setup();
  const thread = cursorThread("thread-queued-edit");
  const threadRef = scopeThreadRef(environmentId, thread.id);
  const draftTarget = queuedRunEditDraftId(threadRef, RunId.make("queued-run"));
  await using _screen = await render(
    <Picker thread={thread} runtime={null} model="auto-smart" draftTarget={draftTarget} />,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();
  const store = useComposerDraftStore.getState();
  expect(store.getComposerDraft(draftTarget)?.modelSelectionByProvider[cursor]?.model).toBe(
    "auto-smart",
  );
  expect(store.getComposerDraft(threadRef)).toBeNull();
  expect(setModelSelection).not.toHaveBeenCalled();
});

it("updates the project default (not global or sticky) when switching models in a project draft", async () => {
  const { setModelSelection, updateSettings } = setup();
  const projectId = ProjectId.make("project-1");
  const thread = cursorThread("thread-new-draft");
  const draftTarget = DraftId.make("draft-new");
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker
        thread={thread}
        runtime={null}
        model="auto-smart"
        draftTarget={draftTarget}
        activeProjectId={projectId}
        isLocalDraftThread
      />
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();

  await vi.waitFor(() =>
    expect(updateSettings).toHaveBeenCalledWith({
      environmentId,
      input: {
        patch: {
          projectSettingsOverrides: {
            [projectId]: { defaultModelSelection: createModelSelection(cursor, "auto-smart") },
          },
        },
      },
    }),
  );
  expect(useComposerDraftStore.getState().stickyActiveProvider).toBeNull();
  expect(useComposerDraftStore.getState().stickyModelSelectionByProvider).toEqual({});
  expect(setModelSelection).not.toHaveBeenCalled();
});

it("updates the task group default (not project or global) when switching models in a task-group draft", async () => {
  const { setModelSelection, updateSettings } = setup();
  const projectId = ProjectId.make("project-1");
  const taskGroupId = TaskGroupId.make("group-1");
  const thread = cursorThread("thread-group-draft");
  const draftTarget = DraftId.make("draft-group");
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker
        thread={thread}
        runtime={null}
        model="auto-smart"
        draftTarget={draftTarget}
        activeProjectId={projectId}
        activeTaskGroupId={taskGroupId}
        isLocalDraftThread
      />
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();

  await vi.waitFor(() =>
    expect(updateSettings).toHaveBeenCalledWith({
      environmentId,
      input: {
        patch: {
          taskGroupDefaultModels: {
            [taskGroupId]: createModelSelection(cursor, "auto-smart"),
          },
        },
      },
    }),
  );
  expect(useComposerDraftStore.getState().stickyActiveProvider).toBeNull();
  expect(setModelSelection).not.toHaveBeenCalled();
});

it("starts a picked model at the effort a saved default gives it, not an older remembered one", async () => {
  const { updateSettings } = setup();
  const projectId = ProjectId.make("project-1");
  useComposerDraftStore.setState({
    stickyOptionsByModelByProvider: {
      [cursor]: { "auto-smart": [{ id: "effort", value: "xhigh" }] },
    },
  });
  const environmentDefault = createModelSelection(cursor, "auto-smart", [
    { id: "effort", value: "high" },
  ]);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker
        thread={cursorThread("thread-saved-effort")}
        runtime={null}
        model="auto-smart"
        draftTarget={DraftId.make("draft-saved-effort")}
        activeProjectId={projectId}
        isLocalDraftThread
        settings={{ ...DEFAULT_UNIFIED_SETTINGS, defaultModelSelection: environmentDefault }}
      />
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();

  await vi.waitFor(() =>
    expect(updateSettings).toHaveBeenCalledWith({
      environmentId,
      input: {
        patch: {
          projectSettingsOverrides: { [projectId]: { defaultModelSelection: environmentDefault } },
        },
      },
    }),
  );
  useComposerDraftStore.setState({ stickyOptionsByModelByProvider: {} });
});

it("restores per-model remembered effort from modelDefaultOptions when picking a model", async () => {
  const { updateSettings } = setup();
  const projectId = ProjectId.make("project-1");
  const rememberedOptions = [{ id: "effort", value: "high" }];
  const expected = createModelSelection(cursor, "auto-smart", rememberedOptions);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker
        thread={cursorThread("thread-model-default-options")}
        runtime={null}
        model="auto-smart"
        draftTarget={DraftId.make("draft-model-default-options")}
        activeProjectId={projectId}
        isLocalDraftThread
        settings={{
          ...DEFAULT_UNIFIED_SETTINGS,
          modelDefaultOptions: { [cursor]: { "auto-smart": rememberedOptions } },
        }}
      />
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();

  await vi.waitFor(() =>
    expect(updateSettings).toHaveBeenCalledWith({
      environmentId,
      input: {
        patch: {
          projectSettingsOverrides: { [projectId]: { defaultModelSelection: expected } },
        },
      },
    }),
  );
});

it("keeps model switches inside a started thread local to that thread", async () => {
  const { setModelSelection, updateSettings } = setup();
  setModelSelection.mockResolvedValue(AsyncResult.success(undefined));
  const thread = cursorThread("thread-started-local");
  appAtomRegistry.set(shellAtom(thread.id), thread);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker
        thread={thread}
        runtime={null}
        model="auto-smart"
        activeProjectId={ProjectId.make("project-1")}
        isLocalDraftThread={false}
      />
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();

  await vi.waitFor(() => expect(setModelSelection).toHaveBeenCalledOnce());
  expect(updateSettings).not.toHaveBeenCalled();
  expect(useComposerDraftStore.getState().stickyActiveProvider).toBeNull();
  expect(useComposerDraftStore.getState().stickyModelSelectionByProvider).toEqual({});
});

it("skips updating the project default when persistAsDefault is false", async () => {
  const { updateSettings } = setup();
  const thread = cursorThread("thread-fallback-dismiss");
  const draftTarget = DraftId.make("draft-fallback");
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker
        thread={thread}
        runtime={null}
        model="auto-smart"
        draftTarget={draftTarget}
        activeProjectId={ProjectId.make("project-1")}
        isLocalDraftThread
        persistAsDefault={false}
      />
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();

  expect(useComposerDraftStore.getState().stickyActiveProvider).toBeNull();
  expect(updateSettings).not.toHaveBeenCalled();
});
