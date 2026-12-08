import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  TaskGroupId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { createModelSelection } from "./model.ts";
import {
  clearProjectSettingsOverrides,
  hasProjectSettingsOverrides,
  planDefaultModelSelectionPatch,
  planModelDefaultOptionsPatch,
  resolveNewThreadDefaultModelSelection,
  resolveNewThreadEnvMode,
  resolveProjectSettings,
  resolveSavedDefaultModelOptions,
  resolveSendEnvMode,
  resolveWorktreeCleanup,
} from "./projectSettings.ts";
import { applyServerSettingsPatch } from "./serverSettings.ts";

const projectId = ProjectId.make("project-a");
const otherProjectId = ProjectId.make("project-b");

describe("resolveSendEnvMode", () => {
  // regression: #21404 non-git projects send from the current checkout, git repos keep their mode
  it.each(["local", "worktree"] as const)(
    "uses local for non-git projects requesting %s",
    (mode) => {
      expect(resolveSendEnvMode({ requestedEnvMode: mode, isGitRepo: false })).toBe("local");
    },
  );

  it.each(["local", "worktree"] as const)("preserves %s for git repositories", (mode) => {
    expect(resolveSendEnvMode({ requestedEnvMode: mode, isGitRepo: true })).toBe(mode);
    expect(
      resolveSendEnvMode({ requestedEnvMode: mode, isGitRepo: false, tracksGitRepositories: true }),
    ).toBe(mode);
  });
});

describe("resolveProjectSettings", () => {
  it("ignores an override left undefined by a forward-compatible decode", () => {
    const resolved = resolveProjectSettings(
      {
        ...DEFAULT_SERVER_SETTINGS,
        defaultRuntimeMode: "full-access",
        projectSettingsOverrides: { [projectId]: { defaultRuntimeMode: undefined } as never },
      },
      projectId,
    );
    expect(resolved.settings.defaultRuntimeMode).toBe("full-access");
    expect(resolved.sources.defaultRuntimeMode).toBe("environment");
    expect(
      hasProjectSettingsOverrides({
        projectSettingsOverrides: { [projectId]: { defaultRuntimeMode: undefined } as never },
      }),
    ).toBe(false);
  });

  it("applies overrides per key and reports their source", () => {
    const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      defaultAutoPull: true,
      sidebarAutoSettleAfterDays: 3,
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: false, sidebarAutoSettleAfterDays: null },
      },
    });
    const resolved = resolveProjectSettings(settings, projectId);
    expect(resolved.settings.defaultAutoPull).toBe(false);
    expect(resolved.settings.sidebarAutoSettleAfterDays).toBeNull();
    expect(resolved.settings.defaultThreadEnvMode).toBe(settings.defaultThreadEnvMode);
    expect(resolved.sources.defaultAutoPull).toBe("project");
    expect(resolved.sources.sidebarAutoSettleAfterDays).toBe("project");
    expect(resolved.sources.defaultThreadEnvMode).toBe("environment");
    expect(resolveProjectSettings(settings, otherProjectId).settings.defaultAutoPull).toBe(true);
  });

  it("honours the aggregate's own fields only until the server has folded them", () => {
    const aggregateModel = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.5");
    const project = {
      defaultModelSelection: aggregateModel,
      defaultThreadEnvMode: "local" as const,
    };
    const unfolded = resolveProjectSettings(
      { ...DEFAULT_SERVER_SETTINGS, projectSettingsFolded: false },
      projectId,
      project,
    );
    expect(unfolded.settings.defaultModelSelection).toEqual(aggregateModel);
    expect(unfolded.settings.defaultThreadEnvMode).toBe("local");
    expect(unfolded.sources.defaultModelSelection).toBe("project");
    const overridden = resolveProjectSettings(
      {
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsFolded: false,
        projectSettingsOverrides: { [projectId]: { defaultThreadEnvMode: "worktree" } },
      },
      projectId,
      project,
    );
    expect(overridden.settings.defaultThreadEnvMode).toBe("worktree");
    const folded = resolveProjectSettings(
      { ...DEFAULT_SERVER_SETTINGS, projectSettingsFolded: true },
      projectId,
      project,
    );
    expect(folded.settings.defaultModelSelection).toBeNull();
    expect(folded.sources.defaultModelSelection).toBe("environment");
  });

  it("keeps the environment default model when the override's provider is disabled", () => {
    const disabledSelection = createModelSelection(ProviderInstanceId.make("claudeAgent"), "opus");
    const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      providerInstances: {
        [ProviderInstanceId.make("claudeAgent")]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          enabled: false,
        },
      },
      projectSettingsOverrides: { [projectId]: { defaultModelSelection: disabledSelection } },
    });
    const resolved = resolveProjectSettings(settings, projectId);
    expect(resolved.settings.defaultModelSelection).toBeNull();
    expect(resolved.sources.defaultModelSelection).toBe("environment");
  });

  // regression: #17556 a hidden project default silently became the catalog's first model
  it.each([
    ["hidden", ["gpt-5.6-terra", "gpt-5.6-sol"], [], "gpt-6.1-sol", "environment"],
    ["visible", ["gpt-5.6-terra"], [], "gpt-5.6-sol", "project"],
    ["custom", ["gpt-5.6-sol"], ["gpt-5.6-sol"], "gpt-5.6-sol", "project"],
  ] as const)(
    "resolves a %s project default model against the environment default",
    (_visibility, hiddenModels, customModels, expectedModel, expectedSource) => {
      const codex = ProviderInstanceId.make("codex");
      const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
        defaultModelSelection: createModelSelection(codex, "gpt-6.1-sol"),
        providerInstances: {
          [codex]: { driver: ProviderDriverKind.make("codex"), config: { customModels } },
        },
        providerModelPreferences: { [codex]: { hiddenModels, modelOrder: [] } },
        projectSettingsOverrides: {
          [projectId]: { defaultModelSelection: createModelSelection(codex, "gpt-5.6-sol") },
        },
      });
      const resolved = resolveProjectSettings(settings, projectId);
      expect(resolved.settings.defaultModelSelection?.model).toBe(expectedModel);
      expect(resolved.sources.defaultModelSelection).toBe(expectedSource);
      expect(resolved.overrides.defaultModelSelection?.model).toBe("gpt-5.6-sol");
    },
  );

  it("resolves a project default on an instance named constructor without model preferences", () => {
    const instanceId = ProviderInstanceId.make("constructor");
    const selection = createModelSelection(instanceId, "gpt-5.4");
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerModelPreferences: {
        [ProviderInstanceId.make("codex")]: { hiddenModels: ["gpt-x"], modelOrder: [] },
      },
      providerInstances: {
        ...DEFAULT_SERVER_SETTINGS.providerInstances,
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: { [projectId]: { defaultModelSelection: selection } },
    };
    const resolved = resolveProjectSettings(settings, projectId);
    expect(resolved.settings.defaultModelSelection).toEqual(selection);
    expect(resolved.sources.defaultModelSelection).toBe("project");
  });

  it("moves text generation off an instance the project turned off", () => {
    const codex = ProviderInstanceId.make("codex");
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      textGenerationModelSelection: createModelSelection(codex, "gpt-5"),
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [codex]: { enabled: false } } },
      },
    };
    expect(
      resolveProjectSettings(settings, projectId).settings.textGenerationModelSelection.instanceId,
    ).toBe(ProviderInstanceId.make("claudeAgent"));
    expect(
      resolveProjectSettings(settings, otherProjectId).settings.textGenerationModelSelection,
    ).toEqual(settings.textGenerationModelSelection);
  });

  it("falls back to a configured instance when every built-in one is off for the project", () => {
    const codex = ProviderInstanceId.make("codex");
    const codexWork = ProviderInstanceId.make("codex_work");
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      textGenerationModelSelection: createModelSelection(codex, "gpt-5"),
      providerInstances: { [codexWork]: { driver: ProviderDriverKind.make("codex"), config: {} } },
      projectSettingsOverrides: {
        [projectId]: {
          providerInstances: {
            [codex]: { enabled: false },
            [ProviderInstanceId.make("claudeAgent")]: { enabled: false },
          },
        },
      },
    };
    expect(
      resolveProjectSettings(settings, projectId).settings.textGenerationModelSelection.instanceId,
    ).toBe(codexWork);
  });
});

describe("resolveProjectSettings with a t3.json", () => {
  it("walks project override, environment value, file, then built-in for file-backed keys", () => {
    const file = { defaultThreadEnvMode: "worktree" as const };
    const fromOverride = resolveProjectSettings(
      {
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsOverrides: { [projectId]: { defaultThreadEnvMode: "local" } },
      },
      projectId,
      null,
      file,
    );
    expect(fromOverride.settings.defaultThreadEnvMode).toBe("local");
    expect(fromOverride.sources.defaultThreadEnvMode).toBe("project");

    const fromEnvironment = resolveProjectSettings(
      { ...DEFAULT_SERVER_SETTINGS, defaultThreadEnvMode: "local" },
      projectId,
      null,
      file,
    );
    expect(fromEnvironment.settings.defaultThreadEnvMode).toBe("local");
    expect(fromEnvironment.sources.defaultThreadEnvMode).toBe("environment");

    const fromFile = resolveProjectSettings(DEFAULT_SERVER_SETTINGS, projectId, null, file);
    expect(fromFile.settings.defaultThreadEnvMode).toBe("worktree");
    expect(fromFile.sources.defaultThreadEnvMode).toBe("t3.json");

    const builtIn = resolveProjectSettings(DEFAULT_SERVER_SETTINGS, projectId, null, null);
    expect(builtIn.settings.defaultThreadEnvMode).toBe("local");
    expect(builtIn.sources.defaultThreadEnvMode).toBe("environment");
    const nullOverride = resolveProjectSettings(
      {
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsOverrides: { [projectId]: { defaultThreadEnvMode: null } as never },
      },
      projectId,
      null,
      file,
    );
    expect(nullOverride.settings.defaultThreadEnvMode).toBe("worktree");
    expect(nullOverride.sources.defaultThreadEnvMode).toBe("t3.json");
    expect(
      resolveProjectSettings(DEFAULT_SERVER_SETTINGS, projectId, null, {}).sources
        .defaultThreadEnvMode,
    ).toBe("environment");
  });
});

describe("resolveNewThreadEnvMode", () => {
  const worktreeEnvironment = resolveProjectSettings(
    { ...DEFAULT_SERVER_SETTINGS, defaultThreadEnvMode: "worktree" },
    projectId,
    null,
    null,
  );
  const newProject = {
    projectSettings: worktreeEnvironment,
    workspaceRoot: "/data/projects/pinball-stats",
    newProjectsRoot: "/data/projects/",
    projectHasThreads: false,
  };

  it("starts a new project's first thread in its checkout", () => {
    expect(resolveNewThreadEnvMode(newProject)).toBe("local");
    expect(
      resolveNewThreadEnvMode({
        ...newProject,
        workspaceRoot: "C:\\Data\\Projects\\Pinball-Stats",
        newProjectsRoot: "c:/data/projects",
      }),
    ).toBe("local");
  });

  it("keeps the configured default once the project has a thread or is not a new project", () => {
    expect(resolveNewThreadEnvMode({ ...newProject, projectHasThreads: true })).toBe("worktree");
    expect(resolveNewThreadEnvMode({ ...newProject, workspaceRoot: "/data/projects" })).toBe(
      "worktree",
    );
    expect(
      resolveNewThreadEnvMode({ ...newProject, workspaceRoot: "/data/projects/a/nested" }),
    ).toBe("worktree");
    expect(resolveNewThreadEnvMode({ ...newProject, workspaceRoot: "/data/projects-old/a" })).toBe(
      "worktree",
    );
    expect(resolveNewThreadEnvMode({ ...newProject, newProjectsRoot: undefined })).toBe("worktree");
  });

  it("treats a backslash in a POSIX projects root as part of a folder name", () => {
    const posixRoot = { ...newProject, newProjectsRoot: "/tmp/t3\\demo/projects" };
    expect(
      resolveNewThreadEnvMode({ ...posixRoot, workspaceRoot: "/tmp/t3\\demo/projects/child" }),
    ).toBe("local");
    expect(
      resolveNewThreadEnvMode({ ...posixRoot, workspaceRoot: "/tmp/t3\\demo/projects/a/nested" }),
    ).toBe("worktree");
  });

  it("lets a project override, or a t3.json the environment defers to, keep worktree mode", () => {
    for (const projectSettings of [
      resolveProjectSettings(
        {
          ...DEFAULT_SERVER_SETTINGS,
          projectSettingsOverrides: { [projectId]: { defaultThreadEnvMode: "worktree" } },
        },
        projectId,
        null,
        null,
      ),
      resolveProjectSettings(DEFAULT_SERVER_SETTINGS, projectId, null, {
        defaultThreadEnvMode: "worktree",
      }),
    ]) {
      expect(resolveNewThreadEnvMode({ ...newProject, projectSettings })).toBe("worktree");
    }
  });
});

describe("projectSettingsOverrides patches", () => {
  it("replaces a project's entry, removes it with null, and drops empty entries", () => {
    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, enableAgentBrowserAccess: false },
        [otherProjectId]: { defaultAutoPull: false },
      },
    });
    expect(hasProjectSettingsOverrides(first)).toBe(true);
    const replaced = applyServerSettingsPatch(first, {
      projectSettingsOverrides: { [projectId]: { enableAgentBrowserAccess: false } },
    });
    expect(replaced.projectSettingsOverrides[projectId]).toEqual({
      enableAgentBrowserAccess: false,
    });
    expect(replaced.projectSettingsOverrides[otherProjectId]).toEqual({ defaultAutoPull: false });
    const emptied = applyServerSettingsPatch(replaced, {
      projectSettingsOverrides: { [projectId]: {} },
    });
    expect(emptied.projectSettingsOverrides[projectId]).toBeUndefined();
    const removed = applyServerSettingsPatch(replaced, {
      projectSettingsOverrides: { [projectId]: null },
    });
    expect(removed.projectSettingsOverrides).toEqual({
      [otherProjectId]: { defaultAutoPull: false },
    });
    expect(hasProjectSettingsOverrides(DEFAULT_SERVER_SETTINGS)).toBe(false);
  });

  it("derives the legacy per-key maps from the generic record", () => {
    const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, enableAgentBrowserAccess: false },
        [otherProjectId]: { defaultProjectScripts: [] },
      },
    });
    expect(settings.projectAutoPullOverrides).toEqual({ [projectId]: true });
    expect(settings.projectAgentBrowserAccessOverrides).toEqual({ [projectId]: false });
    expect(settings.projectScriptOverrides).toEqual({ [otherProjectId]: [] });
  });

  it("translates legacy per-key patches into the generic record", () => {
    const written = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      projectAutoPullOverrides: { [projectId]: true },
      projectAgentBrowserAccessOverrides: { [projectId]: false, [otherProjectId]: true },
    });
    expect(written.projectSettingsOverrides).toEqual({
      [projectId]: { defaultAutoPull: true, enableAgentBrowserAccess: false },
      [otherProjectId]: { enableAgentBrowserAccess: true },
    });
    const cleared = applyServerSettingsPatch(written, {
      projectAgentBrowserAccessOverrides: { [projectId]: null, [otherProjectId]: null },
    });
    expect(cleared.projectSettingsOverrides).toEqual({ [projectId]: { defaultAutoPull: true } });
  });

  it("lets a canonical entry win over a legacy map for the same project", () => {
    const current = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      projectSettingsOverrides: { [projectId]: { defaultAutoPull: true } },
    });
    const next = applyServerSettingsPatch(current, {
      projectSettingsOverrides: { [projectId]: { defaultThreadEnvMode: "local" } },
      projectAutoPullOverrides: { [projectId]: true, [otherProjectId]: false },
    });
    expect(next.projectSettingsOverrides).toEqual({
      [projectId]: { defaultThreadEnvMode: "local" },
      [otherProjectId]: { defaultAutoPull: false },
    });
  });
});

describe("resolveWorktreeCleanup", () => {
  it("inherits machine rules, disables one project and keeps custom rules isolated", () => {
    const machine = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      storageCleanup: {
        worktreeAfterDays: 8,
        worktreeSettledAfterDays: 2,
        worktreeKeepWhen: "any-local-files",
        worktreeOnDelete: true,
        logsAfterDays: 3,
      },
    });
    const inherited = resolveWorktreeCleanup(machine, projectId);
    expect(inherited).toMatchObject({
      worktreeSettledAfterDays: 2,
      worktreeKeepWhen: "any-local-files",
    });
    const off = applyServerSettingsPatch(machine, {
      projectSettingsOverrides: {
        [projectId]: { worktreeCleanup: { mode: "off" } },
      },
    });
    expect(resolveWorktreeCleanup(off, projectId)).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnDelete: false,
      worktreeOnMerge: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "any-local-files",
    });
    expect(resolveWorktreeCleanup(off, otherProjectId)).toEqual(inherited);
    const custom = applyServerSettingsPatch(off, {
      projectSettingsOverrides: {
        [projectId]: {
          worktreeCleanup: {
            mode: "custom",
            rules: { ...inherited, worktreeAfterDays: 15, worktreeSettledAfterDays: 0 },
          },
        },
      },
    });
    expect(resolveWorktreeCleanup(custom, projectId).worktreeAfterDays).toBe(15);
    expect(resolveWorktreeCleanup(custom, projectId).worktreeSettledAfterDays).toBe(0);
    expect(resolveWorktreeCleanup(custom, otherProjectId)).toEqual(inherited);
    expect(custom.storageCleanup.logsAfterDays).toBe(3);
    const reset = applyServerSettingsPatch(custom, {
      projectSettingsOverrides: {
        [projectId]: clearProjectSettingsOverrides(custom, projectId, ["worktreeCleanup"]),
      },
    });
    expect(resolveWorktreeCleanup(reset, projectId)).toEqual(inherited);
  });
  it("completes partial machine custom rules and preserves them across edits", () => {
    const initial = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      storageCleanup: { worktreeAfterDays: 8, worktreeSettledAfterDays: 0, worktreeOnDelete: true },
    });
    const custom = applyServerSettingsPatch(initial, {
      worktreeCleanup: { mode: "custom", rules: { worktreeOnMerge: true } },
    });
    const edited = applyServerSettingsPatch(custom, {
      worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 15 } },
    });
    expect(resolveWorktreeCleanup(edited, null)).toEqual({
      worktreeAfterDays: 15,
      worktreeSettledAfterDays: 0,
      worktreeOnDelete: true,
      worktreeOnMerge: true,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
    });
    expect(
      resolveWorktreeCleanup(applyServerSettingsPatch(edited, { worktreeCleanup: null }), null)
        .worktreeAfterDays,
    ).toBe(8);
  });
});

it("keeps project speech vocabulary on its originating project and clears it to inherit", () => {
  const words = [{ term: "Effect", aliases: ["a fact"] }];
  const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
    projectSettingsOverrides: { [projectId]: { speechProjectCustomWords: words } },
  });
  expect(resolveProjectSettings(settings, projectId).settings.speechProjectCustomWords).toEqual(
    words,
  );
  expect(
    resolveProjectSettings(settings, otherProjectId).settings.speechProjectCustomWords,
  ).toEqual([]);
  const cleared = clearProjectSettingsOverrides(settings, projectId, ["speechProjectCustomWords"]);
  const restored = applyServerSettingsPatch(settings, {
    projectSettingsOverrides: { [projectId]: cleared },
  });
  expect(resolveProjectSettings(restored, projectId).settings.speechProjectCustomWords).toEqual([]);
});

describe("resolveNewThreadDefaultModelSelection", () => {
  const codex = ProviderInstanceId.make("codex");
  const claude = ProviderInstanceId.make("claudeAgent");
  const groupId = TaskGroupId.make("group-a");
  const otherGroupId = TaskGroupId.make("group-b");

  it("prefers task group default, then project override, then global default", () => {
    const globalModel = createModelSelection(codex, "gpt-5.4");
    const projectModel = createModelSelection(codex, "gpt-5.4-mini");
    const groupModel = createModelSelection(claude, "claude-sonnet-4-6");
    const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      defaultModelSelection: globalModel,
      projectSettingsOverrides: { [projectId]: { defaultModelSelection: projectModel } },
      taskGroupDefaultModels: { [groupId]: groupModel },
    });

    expect(resolveNewThreadDefaultModelSelection(settings, projectId, null, groupId)).toEqual(
      groupModel,
    );
    expect(resolveNewThreadDefaultModelSelection(settings, otherProjectId, null, groupId)).toEqual(
      groupModel,
    );
    expect(resolveNewThreadDefaultModelSelection(settings, projectId, null, otherGroupId)).toEqual(
      projectModel,
    );
    expect(resolveNewThreadDefaultModelSelection(settings, projectId, null, null)).toEqual(
      projectModel,
    );
    expect(resolveNewThreadDefaultModelSelection(settings, otherProjectId, null, null)).toEqual(
      globalModel,
    );
  });

  it("falls back when a task group default uses a disabled provider or hidden non-custom model", () => {
    const projectModel = createModelSelection(codex, "gpt-5.4");
    const disabledProviderSettings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      projectSettingsOverrides: {
        [projectId]: {
          defaultModelSelection: projectModel,
          providerInstances: { [claude]: { enabled: false } },
        },
      },
      taskGroupDefaultModels: {
        [groupId]: createModelSelection(claude, "claude-sonnet-4-6"),
      },
    });
    expect(
      resolveNewThreadDefaultModelSelection(disabledProviderSettings, projectId, null, groupId),
    ).toEqual(projectModel);

    const hiddenModelSettings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      defaultModelSelection: projectModel,
      providerModelPreferences: { [codex]: { hiddenModels: ["gpt-5.4-mini"], modelOrder: [] } },
      taskGroupDefaultModels: {
        [groupId]: createModelSelection(codex, "gpt-5.4-mini"),
      },
    });
    expect(
      resolveNewThreadDefaultModelSelection(hiddenModelSettings, projectId, null, groupId),
    ).toEqual(projectModel);
  });
});

describe("planDefaultModelSelectionPatch", () => {
  const codex = ProviderInstanceId.make("codex");
  const claude = ProviderInstanceId.make("claudeAgent");
  const groupId = TaskGroupId.make("group-a");
  const makeProvider = (input: {
    instanceId: ProviderInstanceId;
    driver: string;
    enabled?: boolean;
    availability?: ServerProvider["availability"];
    models: ReadonlyArray<string>;
  }): ServerProvider => ({
    instanceId: input.instanceId,
    driver: ProviderDriverKind.make(input.driver),
    enabled: input.enabled ?? true,
    installed: true,
    version: null,
    status: "ready",
    ...(input.availability ? { availability: input.availability } : {}),
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: input.models.map((slug, index) => ({
      slug,
      name: slug,
      isCustom: false,
      ...(index === 0 ? { isDefault: true } : {}),
      capabilities: {},
    })),
    slashCommands: [],
    skills: [],
  });
  const providers = [
    makeProvider({ instanceId: codex, driver: "codex", models: ["gpt-5.4", "gpt-5.4-mini"] }),
    makeProvider({ instanceId: claude, driver: "claudeAgent", models: ["claude-sonnet-4-6"] }),
  ];

  it("writes the project override without modifying the global environment default", () => {
    const pick = createModelSelection(claude, "claude-sonnet-4-6", [
      { id: "effort", value: "high" },
    ]);
    const initial = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      defaultModelSelection: createModelSelection(codex, "gpt-5.4"),
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true },
      },
    });
    expect(
      planDefaultModelSelectionPatch({
        settings: initial,
        providers,
        projectId,
        selection: pick,
        canWriteSettings: true,
      }),
    ).toEqual({
      projectSettingsOverrides: {
        [projectId]: {
          defaultAutoPull: true,
          defaultModelSelection: pick,
        },
      },
    });
  });

  it("writes only the task group default when a task group is active", () => {
    const initial = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      defaultModelSelection: createModelSelection(codex, "gpt-5.4"),
      projectSettingsOverrides: {
        [projectId]: {
          defaultAutoPull: true,
          defaultModelSelection: createModelSelection(codex, "gpt-5.4-mini"),
        },
      },
    });
    const pick = createModelSelection(claude, "claude-sonnet-4-6");
    expect(
      planDefaultModelSelectionPatch({
        settings: initial,
        providers,
        projectId,
        taskGroupId: groupId,
        selection: pick,
        canWriteSettings: true,
      }),
    ).toEqual({
      taskGroupDefaultModels: {
        [groupId]: pick,
      },
    });
  });

  it("skips writes when unscoped, unchanged, read-only, managed-locked, unavailable, or hidden", () => {
    const saved = createModelSelection(codex, "gpt-5.4");
    const withSaved = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      defaultModelSelection: saved,
    });
    expect(
      planDefaultModelSelectionPatch({
        settings: DEFAULT_SERVER_SETTINGS,
        providers,
        projectId: null,
        taskGroupId: null,
        selection: saved,
        canWriteSettings: true,
      }),
    ).toBeNull();
    expect(
      planDefaultModelSelectionPatch({
        settings: withSaved,
        providers,
        projectId,
        selection: saved,
        canWriteSettings: true,
      }),
    ).toBeNull();
    expect(
      planDefaultModelSelectionPatch({
        settings: DEFAULT_SERVER_SETTINGS,
        providers,
        projectId,
        selection: saved,
        canWriteSettings: false,
      }),
    ).toBeNull();
    expect(
      planDefaultModelSelectionPatch({
        settings: DEFAULT_SERVER_SETTINGS,
        providers,
        projectId,
        selection: saved,
        managedPolicy: { organization: "Acme", lockedSettings: ["defaultModelSelection"] },
        canWriteSettings: true,
      }),
    ).toBeNull();
    expect(
      planDefaultModelSelectionPatch({
        settings: DEFAULT_SERVER_SETTINGS,
        providers,
        projectId,
        selection: createModelSelection(codex, "missing-model"),
        canWriteSettings: true,
      }),
    ).toBeNull();
    const withHidden = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      providerModelPreferences: { [codex]: { hiddenModels: ["gpt-5.4-mini"], modelOrder: [] } },
    });
    expect(
      planDefaultModelSelectionPatch({
        settings: withHidden,
        providers,
        projectId,
        selection: createModelSelection(codex, "gpt-5.4-mini"),
        canWriteSettings: true,
      }),
    ).toBeNull();
  });

  it("still sends a revert back to the stored model when another pick is in flight", () => {
    const stored = createModelSelection(codex, "gpt-5.4");
    const inFlight = createModelSelection(claude, "claude-sonnet-4-6");
    const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      defaultModelSelection: stored,
    });
    expect(
      planDefaultModelSelectionPatch({
        settings,
        providers,
        projectId,
        selection: stored,
        pendingSelection: inFlight,
        canWriteSettings: true,
      }),
    ).toEqual({
      projectSettingsOverrides: {
        [projectId]: { defaultModelSelection: stored },
      },
    });
    expect(
      planDefaultModelSelectionPatch({
        settings,
        providers,
        projectId,
        taskGroupId: groupId,
        selection: stored,
        pendingSelection: inFlight,
        canWriteSettings: true,
      }),
    ).toEqual({
      taskGroupDefaultModels: { [groupId]: stored },
    });
    expect(
      planDefaultModelSelectionPatch({
        settings,
        providers,
        projectId,
        selection: inFlight,
        pendingSelection: inFlight,
        canWriteSettings: true,
      }),
    ).toBeNull();
  });

  it("accepts configured custom models even when omitted from the provider catalog", () => {
    const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      providerInstances: {
        [codex]: {
          driver: ProviderDriverKind.make("codex"),
          config: { customModels: ["my-custom-codex"] },
        },
      },
    });
    const pick = createModelSelection(codex, "my-custom-codex");
    expect(
      planDefaultModelSelectionPatch({
        settings,
        providers,
        projectId,
        selection: pick,
        canWriteSettings: true,
      }),
    ).toEqual({
      projectSettingsOverrides: {
        [projectId]: { defaultModelSelection: pick },
      },
    });
  });

  it("remembers per-model options alongside scope defaults when requested", () => {
    const pick = createModelSelection(claude, "claude-sonnet-4-6", [
      { id: "effort", value: "high" },
    ]);
    expect(
      planDefaultModelSelectionPatch({
        settings: DEFAULT_SERVER_SETTINGS,
        providers,
        projectId,
        selection: pick,
        canWriteSettings: true,
        rememberModelOptions: true,
      }),
    ).toEqual({
      projectSettingsOverrides: {
        [projectId]: { defaultModelSelection: pick },
      },
      modelDefaultOptions: {
        [claude]: { "claude-sonnet-4-6": [{ id: "effort", value: "high" }] },
      },
    });

    const standalone = planModelDefaultOptionsPatch({
      settings: DEFAULT_SERVER_SETTINGS,
      providers,
      projectId,
      selection: pick,
      canWriteSettings: true,
    });
    expect(standalone).toEqual({
      modelDefaultOptions: {
        [claude]: { "claude-sonnet-4-6": [{ id: "effort", value: "high" }] },
      },
    });
  });

  it("clears modelDefaultOptions when resetting to empty, or keeps [] to override an environment default", () => {
    const withRemembered = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      modelDefaultOptions: {
        [codex]: { "gpt-5.4": [{ id: "reasoningEffort", value: "high" }] },
      },
    });
    expect(
      planModelDefaultOptionsPatch({
        settings: withRemembered,
        providers,
        projectId,
        selection: createModelSelection(codex, "gpt-5.4"),
        canWriteSettings: true,
      }),
    ).toEqual({
      modelDefaultOptions: { [codex]: { "gpt-5.4": null } },
    });

    const withEnvDefault = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      defaultModelSelection: createModelSelection(codex, "gpt-5.4", [
        { id: "reasoningEffort", value: "high" },
      ]),
    });
    expect(
      planModelDefaultOptionsPatch({
        settings: withEnvDefault,
        providers,
        projectId,
        selection: createModelSelection(codex, "gpt-5.4"),
        canWriteSettings: true,
      }),
    ).toEqual({
      modelDefaultOptions: { [codex]: { "gpt-5.4": [] } },
    });
  });
});

describe("resolveSavedDefaultModelOptions", () => {
  const projectId = ProjectId.make("project-1");
  const groupId = TaskGroupId.make("group-1");
  const codex = ProviderInstanceId.make("codex");
  const claude = ProviderInstanceId.make("claudeAgent");

  it("prefers task group, then project, then remembered per-model options, then environment default", () => {
    const base = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      defaultModelSelection: createModelSelection(codex, "gpt-5.4", [
        { id: "reasoningEffort", value: "low" },
      ]),
    });
    expect(
      resolveSavedDefaultModelOptions(base, { projectId }, { instanceId: codex, model: "gpt-5.4" }),
    ).toEqual([{ id: "reasoningEffort", value: "low" }]);

    const withPerModel = applyServerSettingsPatch(base, {
      modelDefaultOptions: {
        [codex]: { "gpt-5.4": [{ id: "reasoningEffort", value: "high" }] },
        [claude]: { "claude-sonnet-4-6": [{ id: "effort", value: "medium" }] },
      },
    });
    expect(
      resolveSavedDefaultModelOptions(
        withPerModel,
        { projectId },
        { instanceId: codex, model: "gpt-5.4" },
      ),
    ).toEqual([{ id: "reasoningEffort", value: "high" }]);
    expect(
      resolveSavedDefaultModelOptions(
        withPerModel,
        { projectId },
        { instanceId: claude, model: "claude-sonnet-4-6" },
      ),
    ).toEqual([{ id: "effort", value: "medium" }]);

    const withProject = applyServerSettingsPatch(withPerModel, {
      projectSettingsOverrides: {
        [projectId]: {
          defaultModelSelection: createModelSelection(codex, "gpt-5.4", [
            { id: "reasoningEffort", value: "medium" },
          ]),
        },
      },
    });
    expect(
      resolveSavedDefaultModelOptions(
        withProject,
        { projectId },
        { instanceId: codex, model: "gpt-5.4" },
      ),
    ).toEqual([{ id: "reasoningEffort", value: "medium" }]);

    const withGroup = applyServerSettingsPatch(withProject, {
      taskGroupDefaultModels: {
        [groupId]: createModelSelection(codex, "gpt-5.4", [
          { id: "reasoningEffort", value: "xhigh" },
        ]),
      },
    });
    expect(
      resolveSavedDefaultModelOptions(
        withGroup,
        { projectId, taskGroupId: groupId },
        { instanceId: codex, model: "gpt-5.4" },
      ),
    ).toEqual([{ id: "reasoningEffort", value: "xhigh" }]);
  });

  it("ignores prototype keys when looking up per-model options", () => {
    expect(
      resolveSavedDefaultModelOptions(
        DEFAULT_SERVER_SETTINGS,
        { projectId },
        { instanceId: ProviderInstanceId.make("constructor"), model: "toString" },
      ),
    ).toBeUndefined();
  });
});
