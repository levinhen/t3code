import type {
  DisabledSkills,
  DisabledSkillsProjectOverride,
  McpServerConfig,
  McpServerProjectOverrides,
  McpServers,
} from "@t3tools/contracts/agentTools";
import type { ProjectId, TaskGroupId } from "@t3tools/contracts/baseSchemas";
import type { ThreadEnvMode } from "@t3tools/contracts/environment";
import {
  isManagedSettingPath,
  type ManagedPolicySummary,
} from "@t3tools/contracts/managedPolicy";
import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import {
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  resolveProjectProviderInstanceEnabled,
  resolveTextGenerationSelectionEnabled,
  type ProjectScopedServerSettingKey,
  type ProjectSettingsOverrides,
  type ServerSettings,
  type ServerSettingsPatch,
  type WorktreeCleanupRules,
} from "@t3tools/contracts/settings";
import {
  PROJECT_FILE_BACKED_SETTINGS,
  type ProjectFileBackedSettingKey,
  type ResolvedServerSettings,
  type T3ProjectFile,
} from "@t3tools/contracts/t3ProjectFile";
import * as Equal from "effect/Equal";
import { createModelSelection, readCustomModelEntries, resolveSelectableModel } from "./model.ts";
import { modelEffortDefault, withModelEffortDefault } from "./modelEffortDefaults.ts";
import { isWindowsAbsolutePath, normalizeProjectPathForComparison } from "./path.ts";
import { fallbackTextGenerationModelSelection } from "./serverSettings.ts";

export type ProjectSettingSource = "environment" | "project" | "t3.json";

export type ProjectSettingSources = Readonly<
  Record<ProjectScopedServerSettingKey, ProjectSettingSource>
>;

export interface ResolvedProjectSettings<Settings extends ServerSettings = ServerSettings> {
  readonly settings: Settings;
  readonly sources: ProjectSettingSources;
  readonly overrides: ProjectSettingsOverrides;
}

const EMPTY_OVERRIDES: ProjectSettingsOverrides = {};

const ENVIRONMENT_SOURCES: ProjectSettingSources = Object.fromEntries(
  PROJECT_SCOPED_SERVER_SETTING_KEYS.map((key) => [key, "environment"]),
) as Record<ProjectScopedServerSettingKey, ProjectSettingSource>;

export function hasProjectSettingsOverrides(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
): boolean {
  for (const entry of Object.values(settings.projectSettingsOverrides)) {
    // Forward-compatible decoding can leave a present undefined, which is not an override.
    if (Object.values(entry).some((value) => value !== undefined)) return true;
  }
  return false;
}

/** Legacy aggregate fields apply only until folded into overrides, so stale values cannot undo later resets. */
export interface LegacyProjectSettingsFields {
  readonly defaultModelSelection?: ModelSelection | null | undefined;
  readonly defaultThreadEnvMode?: ThreadEnvMode | null | undefined;
}

export function resolveProjectSettings(
  settings: ServerSettings,
  projectId: ProjectId | null,
  project?: LegacyProjectSettingsFields | null,
): ResolvedProjectSettings;
export function resolveProjectSettings(
  settings: ServerSettings,
  projectId: ProjectId | null,
  project: LegacyProjectSettingsFields | null | undefined,
  projectFile: T3ProjectFile | null,
): ResolvedProjectSettings<ResolvedServerSettings>;
export function resolveProjectSettings(
  settings: ServerSettings,
  projectId: ProjectId | null,
  project?: LegacyProjectSettingsFields | null,
  projectFile?: T3ProjectFile | null,
): ResolvedProjectSettings {
  const resolved = withDefaultModelEffort(resolveProjectOverrides(settings, projectId, project));
  return projectFile === undefined ? resolved : applyProjectFile(resolved, projectFile);
}

function withDefaultModelEffort(resolved: ResolvedProjectSettings): ResolvedProjectSettings {
  const selection = resolved.settings.defaultModelSelection;
  if (selection === null) return resolved;
  const defaultModelSelection = withModelEffortDefault(resolved.settings, selection);
  return defaultModelSelection === selection
    ? resolved
    : { ...resolved, settings: { ...resolved.settings, defaultModelSelection } };
}

function applyProjectFile(
  resolved: ResolvedProjectSettings,
  projectFile: T3ProjectFile | null,
): ResolvedProjectSettings {
  let effective: Record<string, unknown> | null = null;
  let sources: Record<ProjectScopedServerSettingKey, ProjectSettingSource> | null = null;
  for (const key of Object.keys(PROJECT_FILE_BACKED_SETTINGS) as ProjectFileBackedSettingKey[]) {
    if (resolved.settings[key] !== null) continue;
    const { value, source } = resolveProjectFileBackedSetting(key, null, projectFile);
    effective ??= { ...resolved.settings };
    sources ??= { ...resolved.sources };
    effective[key] = value;
    sources[key] = source;
  }
  return effective === null || sources === null
    ? resolved
    : { ...resolved, settings: effective as ServerSettings, sources };
}

export function resolveProjectFileBackedSetting<K extends ProjectFileBackedSettingKey>(
  key: K,
  setting: ServerSettings[K],
  projectFile: T3ProjectFile | null,
): { value: ResolvedServerSettings[K]; source: ProjectSettingSource } {
  if (setting !== null) {
    return { value: setting as ResolvedServerSettings[K], source: "environment" };
  }
  const { field, builtIn } = PROJECT_FILE_BACKED_SETTINGS[key];
  const fromFile = projectFile?.[field] as ResolvedServerSettings[K] | undefined;
  return fromFile === undefined
    ? { value: builtIn as ResolvedServerSettings[K], source: "environment" }
    : { value: fromFile, source: "t3.json" };
}

function isDefaultModelSelectionAllowed(
  settings: ServerSettings,
  projectId: ProjectId | null,
  selection: ModelSelection,
): boolean {
  if (!resolveProjectProviderInstanceEnabled(settings, projectId, selection.instanceId)) {
    return false;
  }
  // Clients resolve a hidden model to the catalog's first visible one, so a
  // hidden default would silently pick a model nobody chose.
  // Custom models stay visible even when listed as hidden, as in the clients.
  const config = settings.providerInstances[selection.instanceId]?.config as
    | { customModels?: unknown }
    | undefined;
  if (
    settings.providerModelPreferences?.[selection.instanceId]?.hiddenModels?.includes(
      selection.model,
    ) &&
    !readCustomModelEntries(config?.customModels).some((entry) => entry.slug === selection.model)
  ) {
    return false;
  }
  return true;
}

export function resolveNewThreadDefaultModelSelection(
  settings: ServerSettings,
  projectId: ProjectId | null,
  project?: LegacyProjectSettingsFields | null,
  taskGroupId?: TaskGroupId | null,
): ModelSelection | null {
  if (taskGroupId != null) {
    const groupDefault = settings.taskGroupDefaultModels[taskGroupId];
    if (
      groupDefault !== undefined &&
      isDefaultModelSelectionAllowed(settings, projectId, groupDefault)
    ) {
      return withModelEffortDefault(settings, groupDefault);
    }
  }
  return resolveProjectSettings(settings, projectId, project).settings.defaultModelSelection;
}

type SavedModelOptionSettings = Pick<
  ServerSettings,
  | "taskGroupDefaultModels"
  | "projectSettingsOverrides"
  | "defaultModelSelection"
  | "modelDefaultOptions"
  | "modelEffortDefaults"
>;

interface ModelDefaultScope {
  readonly projectId: ProjectId | null;
  readonly taskGroupId?: TaskGroupId | null;
}

/**
 * Options saved for this model by its task group or project default, its remembered
 * per-model default, or the environment default, at the effort fixed for it in Settings.
 * Undefined when none names it.
 */
export function resolveSavedDefaultModelOptions(
  settings: SavedModelOptionSettings,
  scope: ModelDefaultScope,
  selection: Pick<ModelSelection, "instanceId" | "model">,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  const { instanceId, model } = selection;
  const remembered = resolveRememberedModelOptions(settings, scope, selection);
  if (modelEffortDefault(settings, selection) === undefined) return remembered;
  return withModelEffortDefault(settings, { instanceId, model, options: remembered ?? [] }).options;
}

function resolveRememberedModelOptions(
  settings: SavedModelOptionSettings,
  scope: ModelDefaultScope,
  selection: Pick<ModelSelection, "instanceId" | "model">,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  const scoped = [
    scope.taskGroupId == null ? undefined : settings.taskGroupDefaultModels[scope.taskGroupId],
    scope.projectId === null
      ? undefined
      : settings.projectSettingsOverrides[scope.projectId]?.defaultModelSelection,
  ].find(
    (candidate) =>
      candidate?.instanceId === selection.instanceId && candidate.model === selection.model,
  );
  if (scoped) return scoped.options ?? [];
  const byModel = Object.hasOwn(settings.modelDefaultOptions, selection.instanceId)
    ? settings.modelDefaultOptions[selection.instanceId]
    : undefined;
  const remembered =
    byModel !== undefined && Object.hasOwn(byModel, selection.model)
      ? byModel[selection.model]
      : undefined;
  if (remembered !== undefined) return remembered;
  const environment = settings.defaultModelSelection;
  if (environment?.instanceId === selection.instanceId && environment.model === selection.model) {
    return environment.options ?? [];
  }
  return undefined;
}

function resolveProjectOverrides(
  settings: ServerSettings,
  projectId: ProjectId | null,
  project?: LegacyProjectSettingsFields | null,
): ResolvedProjectSettings {
  const stored = projectId === null ? undefined : settings.projectSettingsOverrides[projectId];
  const overrides: ProjectSettingsOverrides =
    project == null || settings.projectSettingsFolded
      ? (stored ?? EMPTY_OVERRIDES)
      : {
          ...(project.defaultModelSelection != null
            ? { defaultModelSelection: project.defaultModelSelection }
            : {}),
          ...(project.defaultThreadEnvMode != null
            ? { defaultThreadEnvMode: project.defaultThreadEnvMode }
            : {}),
          ...stored,
        };
  if (Object.keys(overrides).length === 0) {
    return { settings, sources: ENVIRONMENT_SOURCES, overrides: EMPTY_OVERRIDES };
  }
  const sources: Record<ProjectScopedServerSettingKey, ProjectSettingSource> = {
    ...ENVIRONMENT_SOURCES,
  };
  const effective: Record<string, unknown> = { ...settings };
  for (const key of PROJECT_SCOPED_SERVER_SETTING_KEYS) {
    if (!Object.hasOwn(overrides, key)) continue;
    const value = overrides[key];
    // Forward-compatible decoding can leave a present undefined, which is not an override.
    if (value === undefined) continue;
    // Sparse per-name overrides: the project adds to and switches the
    // environment's entries instead of replacing the whole value, so a server
    // or skill added to the environment later still reaches the project.
    if (key === "mcpServers") {
      effective[key] = mergeProjectMcpServers(settings.mcpServers, overrides.mcpServers);
      sources[key] = "project";
      continue;
    }
    if (key === "disabledSkills") {
      effective[key] = mergeProjectDisabledSkills(
        settings.disabledSkills,
        overrides.disabledSkills,
      );
      sources[key] = "project";
      continue;
    }
    if (
      (key === "textGenerationModelSelection" ||
        key === "sourceControlWriterModelSelection" ||
        key === "reviewGuideModelSelection") &&
      value !== undefined &&
      value !== null &&
      !(
        key === "textGenerationModelSelection" || key === "sourceControlWriterModelSelection"
          ? resolveTextGenerationSelectionEnabled
          : resolveProjectProviderInstanceEnabled
      )(settings, projectId, (value as ModelSelection).instanceId)
    ) {
      continue;
    }
    if (
      key === "defaultModelSelection" &&
      value !== null &&
      !isDefaultModelSelectionAllowed(settings, projectId, value as ModelSelection)
    ) {
      continue;
    }
    effective[key] = value;
    sources[key] = "project";
  }
  const textGeneration = effective.textGenerationModelSelection as ModelSelection;
  if (!resolveTextGenerationSelectionEnabled(settings, projectId, textGeneration.instanceId)) {
    const fallback = fallbackTextGenerationModelSelection(
      settings.providerInstances,
      (instanceId) => resolveProjectProviderInstanceEnabled(settings, projectId, instanceId),
      { defaultModelSelection: effective.defaultModelSelection as ModelSelection | null },
    );
    if (fallback !== null) effective.textGenerationModelSelection = fallback;
  }
  return { settings: effective as ServerSettings, sources, overrides };
}

/**
 * The environment's servers with a project's entries applied by name: an
 * entry with a transport adds or replaces a server, one without only switches
 * the inherited server. A switch for a server the environment no longer has
 * is dropped.
 */
function mergeProjectMcpServers(
  environment: McpServers,
  project: McpServerProjectOverrides | undefined,
): McpServers {
  if (project === undefined) return environment;
  const merged: Record<string, McpServerConfig> = { ...environment };
  for (const [name, entry] of Object.entries(project)) {
    if (entry.transport !== undefined) {
      merged[name] = { enabled: entry.enabled, transport: entry.transport };
      continue;
    }
    const inherited = Object.hasOwn(environment, name) ? environment[name] : undefined;
    if (inherited !== undefined) merged[name] = { ...inherited, enabled: entry.enabled };
  }
  return merged as McpServers;
}

/**
 * The environment's disabled skills with a project's per-name switches
 * applied. Names match ignoring case, as agents and the composer match them.
 */
export function mergeProjectDisabledSkills(
  environment: DisabledSkills,
  project: DisabledSkillsProjectOverride | undefined,
): DisabledSkills {
  if (project === undefined) return environment;
  const disabled = new Map(environment.map((name) => [name.toLowerCase(), name]));
  for (const [name, off] of Object.entries(project)) {
    if (off) disabled.set(name.toLowerCase(), disabled.get(name.toLowerCase()) ?? name);
    else disabled.delete(name.toLowerCase());
  }
  return [...disabled.values()].sort();
}

/** New name-only projects use their checkout until the first thread, even when the default is worktree. */
export function resolveNewThreadEnvMode(input: {
  readonly projectSettings: ResolvedProjectSettings<ResolvedServerSettings>;
  readonly workspaceRoot: string | null;
  readonly newProjectsRoot: string | null | undefined;
  readonly projectHasThreads: boolean;
}): ThreadEnvMode {
  const configured = input.projectSettings.settings.defaultThreadEnvMode;
  if (
    configured === "local" ||
    input.projectHasThreads ||
    input.projectSettings.sources.defaultThreadEnvMode !== "environment" ||
    input.workspaceRoot === null ||
    input.newProjectsRoot == null
  ) {
    return configured;
  }
  const root = normalizeProjectPathForComparison(input.newProjectsRoot);
  const folder = normalizeProjectPathForComparison(input.workspaceRoot);
  const separator = isWindowsAbsolutePath(root) ? "\\" : "/";
  const prefix = root.endsWith(separator) ? root : `${root}${separator}`;
  const isNewProjectFolder =
    folder.startsWith(prefix) &&
    folder.length > prefix.length &&
    !folder.slice(prefix.length).includes(separator);
  return isNewProjectFolder ? "local" : configured;
}

/** Worktree mode needs a repository: the project folder, or a folder the project tracks. */
export function resolveSendEnvMode(input: {
  readonly requestedEnvMode: ThreadEnvMode;
  readonly isGitRepo: boolean;
  readonly tracksGitRepositories?: boolean;
}): ThreadEnvMode {
  return input.isGitRepo || input.tracksGitRepositories === true ? input.requestedEnvMode : "local";
}

export function clearProjectSettingsOverrides(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectId: ProjectId,
  keys: readonly ProjectScopedServerSettingKey[],
): ProjectSettingsOverrides | null {
  const current = settings.projectSettingsOverrides[projectId];
  if (current === undefined) return null;
  const next = { ...current };
  for (const key of keys) delete next[key];
  return Object.keys(next).length === 0 ? null : next;
}

function resolveWritableModelSelection(input: {
  readonly settings: ServerSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
  readonly selection: ModelSelection;
  readonly managedPolicy?: ManagedPolicySummary | null;
  readonly canWriteSettings: boolean;
}): ModelSelection | null {
  if (!input.canWriteSettings) return null;
  if (isManagedSettingPath(input.managedPolicy ?? undefined, "defaultModelSelection")) return null;
  const provider = input.providers.find(
    (candidate) => candidate.instanceId === input.selection.instanceId,
  );
  if (!provider || !provider.enabled || !isProviderAvailable(provider)) return null;
  if (
    !resolveProjectProviderInstanceEnabled(input.settings, input.projectId, provider.instanceId)
  ) {
    return null;
  }
  const trimmedModel = input.selection.model.trim();
  if (trimmedModel.length === 0) return null;
  const config = input.settings.providerInstances[provider.instanceId]?.config as
    | { customModels?: unknown }
    | undefined;
  const isCustom = readCustomModelEntries(config?.customModels).some(
    (entry) => entry.slug === trimmedModel,
  );
  const resolvedModel = isCustom
    ? trimmedModel
    : resolveSelectableModel(provider.driver, trimmedModel, provider.models);
  if (resolvedModel === null) return null;
  if (
    !isCustom &&
    input.settings.providerModelPreferences?.[provider.instanceId]?.hiddenModels?.includes(
      resolvedModel,
    )
  ) {
    return null;
  }
  return createModelSelection(provider.instanceId, resolvedModel, input.selection.options);
}

function planModelOptionsEntry(input: {
  readonly settings: ServerSettings;
  readonly selection: ModelSelection;
  readonly pendingOptions?: ReadonlyArray<ProviderOptionSelection> | null | undefined;
}): NonNullable<ServerSettingsPatch["modelDefaultOptions"]> | null {
  const { instanceId, model } = input.selection;
  const nextOptions = input.selection.options ?? [];
  const byModel = Object.hasOwn(input.settings.modelDefaultOptions, instanceId)
    ? input.settings.modelDefaultOptions[instanceId]
    : undefined;
  const stored =
    byModel !== undefined && Object.hasOwn(byModel, model) ? byModel[model] : undefined;
  const environmentOptions =
    input.settings.defaultModelSelection?.instanceId === instanceId &&
    input.settings.defaultModelSelection.model === model
      ? (input.settings.defaultModelSelection.options ?? [])
      : [];
  const current = input.pendingOptions ?? stored ?? environmentOptions;
  if (Equal.equals(current, nextOptions)) return null;
  // Clear the entry when reverting to empty unless the environment default gives this model options.
  const patchValue =
    nextOptions.length === 0 && environmentOptions.length === 0 ? null : nextOptions;
  return { [instanceId]: { [model]: patchValue } };
}

/**
 * Plans the settings patch that remembers a model's preferred options (such as reasoning effort)
 * across scopes without changing any project, task group, or environment default model.
 */
export function planModelDefaultOptionsPatch(input: {
  readonly settings: ServerSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
  readonly selection: ModelSelection;
  readonly managedPolicy?: ManagedPolicySummary | null;
  readonly canWriteSettings: boolean;
  readonly pendingOptions?: ReadonlyArray<ProviderOptionSelection> | null;
}): ServerSettingsPatch | null {
  const nextSelection = resolveWritableModelSelection(input);
  if (nextSelection === null) return null;
  const modelDefaultOptions = planModelOptionsEntry({
    settings: input.settings,
    selection: nextSelection,
    pendingOptions: input.pendingOptions,
  });
  return modelDefaultOptions === null ? null : { modelDefaultOptions };
}

/**
 * Plans the settings patch that saves a new-thread model pick as the default for its task group
 * or project. Never modifies the global environment-wide `defaultModelSelection`.
 */
export function planDefaultModelSelectionPatch(input: {
  readonly settings: ServerSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
  readonly project?: LegacyProjectSettingsFields | null;
  readonly taskGroupId?: TaskGroupId | null;
  readonly selection: ModelSelection;
  readonly managedPolicy?: ManagedPolicySummary | null;
  readonly canWriteSettings: boolean;
  readonly pendingSelection?: ModelSelection | null;
  readonly rememberModelOptions?: boolean;
  readonly pendingModelOptions?: ReadonlyArray<ProviderOptionSelection> | null;
}): ServerSettingsPatch | null {
  const nextSelection = resolveWritableModelSelection(input);
  if (nextSelection === null) return null;
  const modelDefaultOptions =
    input.rememberModelOptions === true
      ? planModelOptionsEntry({
          settings: input.settings,
          selection: nextSelection,
          pendingOptions: input.pendingModelOptions,
        })
      : null;
  let scopePatch: ServerSettingsPatch | null = null;
  if (input.taskGroupId != null || input.projectId !== null) {
    const current =
      input.pendingSelection ??
      resolveNewThreadDefaultModelSelection(
        input.settings,
        input.projectId,
        input.project,
        input.taskGroupId,
      );
    if (!Equal.equals(current, nextSelection)) {
      scopePatch =
        input.taskGroupId != null
          ? {
              taskGroupDefaultModels: {
                [input.taskGroupId]: nextSelection,
              },
            }
          : {
              projectSettingsOverrides: {
                [input.projectId!]: {
                  ...input.settings.projectSettingsOverrides[input.projectId!],
                  defaultModelSelection: nextSelection,
                },
              },
            };
    }
  }
  if (scopePatch === null && modelDefaultOptions === null) return null;
  return {
    ...scopePatch,
    ...(modelDefaultOptions !== null ? { modelDefaultOptions } : {}),
  };
}

export function resolveWorktreeCleanup(
  settings: ServerSettings,
  projectId: ProjectId | null,
): WorktreeCleanupRules {
  const policy = resolveProjectSettings(settings, projectId).settings.worktreeCleanup;
  if (policy?.mode === "custom") return policy.rules;
  if (policy?.mode === "off")
    return {
      worktreeKeepWhen: settings.storageCleanup.worktreeKeepWhen,
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
    };
  const {
    worktreeKeepWhen,
    worktreeAfterDays,
    worktreeSettledAfterDays,
    worktreeOnMerge,
    worktreeOnDelete,
    worktreeUnchanged,
  } = settings.storageCleanup;
  return {
    worktreeKeepWhen,
    worktreeAfterDays,
    worktreeSettledAfterDays,
    worktreeOnMerge,
    worktreeOnDelete,
    worktreeUnchanged,
  };
}
