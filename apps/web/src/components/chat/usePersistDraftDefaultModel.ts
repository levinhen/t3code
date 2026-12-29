import { RegistryContext } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId, TaskGroupId } from "@t3tools/contracts/baseSchemas";
import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import {
  planDefaultModelSelectionPatch,
  planModelDefaultOptionsPatch,
} from "@t3tools/shared/projectSettings";
import { useContext } from "react";

import { readProject } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

interface PendingDefaultModelWrite {
  readonly count: number;
  readonly selection: ModelSelection;
}

interface PendingModelOptionsWrite {
  readonly count: number;
  readonly options: ReadonlyArray<ProviderOptionSelection>;
}

const pendingDefaultModelByScope = new Map<string, PendingDefaultModelWrite>();
const pendingModelOptionsByModel = new Map<string, PendingModelOptionsWrite>();

function scopeKey(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  taskGroupId: TaskGroupId | null,
): string {
  return taskGroupId != null
    ? `${environmentId}:group:${taskGroupId}`
    : `${environmentId}:project:${projectId ?? ""}`;
}

function modelOptionsKey(
  environmentId: EnvironmentId,
  instanceId: ProviderInstanceId,
  model: string,
): string {
  return `${environmentId}:${instanceId}:${model}`;
}

function extractModelOptionsPatchEntry(
  environmentId: EnvironmentId,
  patch: ServerSettingsPatch["modelDefaultOptions"],
): { readonly key: string; readonly options: ReadonlyArray<ProviderOptionSelection> } | null {
  if (!patch) return null;
  for (const [instanceId, byModel] of Object.entries(patch)) {
    for (const [model, value] of Object.entries(byModel)) {
      return {
        key: modelOptionsKey(environmentId, instanceId as ProviderInstanceId, model),
        options: value ?? [],
      };
    }
  }
  return null;
}

function bumpPendingModelOptions(
  key: string,
  options: ReadonlyArray<ProviderOptionSelection>,
): void {
  const pending = pendingModelOptionsByModel.get(key);
  pendingModelOptionsByModel.set(key, {
    count: (pending?.count ?? 0) + 1,
    options,
  });
}

function releasePendingModelOptions(key: string): void {
  const current = pendingModelOptionsByModel.get(key);
  if (!current) return;
  if (current.count <= 1) pendingModelOptionsByModel.delete(key);
  else pendingModelOptionsByModel.set(key, { ...current, count: current.count - 1 });
}

/**
 * Syncs a new-thread model or option pick to its task group or project default,
 * leaving the global default unchanged and skipping read-only or managed-locked environments.
 */
export function usePersistDraftDefaultModel() {
  const registry = useContext(RegistryContext);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "default model update",
    reportFailure: false,
  });
  return (input: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId | null;
    readonly taskGroupId?: TaskGroupId | null;
    readonly selection: ModelSelection;
    readonly rememberModelOptions?: boolean;
  }) => {
    const serverConfig = registry.get(serverEnvironment.configValueAtom(input.environmentId));
    if (!serverConfig) return;
    const taskGroupId = input.taskGroupId ?? null;
    const project =
      input.projectId !== null
        ? readProject(scopeProjectRef(input.environmentId, input.projectId))
        : null;
    const key = scopeKey(input.environmentId, input.projectId, taskGroupId);
    const pending = pendingDefaultModelByScope.get(key);
    const pendingOptions = pendingModelOptionsByModel.get(
      modelOptionsKey(input.environmentId, input.selection.instanceId, input.selection.model),
    );
    const patch = planDefaultModelSelectionPatch({
      settings: serverConfig.settings,
      providers: serverConfig.providers,
      projectId: input.projectId,
      project,
      taskGroupId,
      selection: input.selection,
      managedPolicy: serverConfig.managedPolicy ?? null,
      canWriteSettings: readEnvironmentScope(input.environmentId, AuthSettingsWriteScope),
      pendingSelection: pending?.selection ?? null,
      ...(input.rememberModelOptions === true
        ? {
            rememberModelOptions: true,
            pendingModelOptions: pendingOptions?.options ?? null,
          }
        : {}),
    });
    if (patch === null) return;
    const nextScopeSelection =
      (taskGroupId !== null ? patch.taskGroupDefaultModels?.[taskGroupId] : null) ??
      (input.projectId !== null
        ? patch.projectSettingsOverrides?.[input.projectId]?.defaultModelSelection
        : null) ??
      null;
    if (nextScopeSelection !== null) {
      pendingDefaultModelByScope.set(key, {
        count: (pending?.count ?? 0) + 1,
        selection: nextScopeSelection,
      });
    }
    const modelOptionsEntry = extractModelOptionsPatchEntry(
      input.environmentId,
      patch.modelDefaultOptions,
    );
    if (modelOptionsEntry !== null) {
      bumpPendingModelOptions(modelOptionsEntry.key, modelOptionsEntry.options);
    }
    void updateSettings({
      environmentId: input.environmentId,
      input: { patch },
    }).finally(() => {
      if (nextScopeSelection !== null) {
        const current = pendingDefaultModelByScope.get(key);
        if (current) {
          if (current.count <= 1) pendingDefaultModelByScope.delete(key);
          else pendingDefaultModelByScope.set(key, { ...current, count: current.count - 1 });
        }
      }
      if (modelOptionsEntry !== null) {
        releasePendingModelOptions(modelOptionsEntry.key);
      }
    });
  };
}

/**
 * Remembers a model's preferred options (such as reasoning effort) without changing
 * any project, task group, or environment default model.
 */
export function usePersistModelDefaultOptions() {
  const registry = useContext(RegistryContext);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "model options update",
    reportFailure: false,
  });
  return (input: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId | null;
    readonly selection: ModelSelection;
  }) => {
    const serverConfig = registry.get(serverEnvironment.configValueAtom(input.environmentId));
    if (!serverConfig) return;
    const pendingOptions = pendingModelOptionsByModel.get(
      modelOptionsKey(input.environmentId, input.selection.instanceId, input.selection.model),
    );
    const patch = planModelDefaultOptionsPatch({
      settings: serverConfig.settings,
      providers: serverConfig.providers,
      projectId: input.projectId,
      selection: input.selection,
      managedPolicy: serverConfig.managedPolicy ?? null,
      canWriteSettings: readEnvironmentScope(input.environmentId, AuthSettingsWriteScope),
      pendingOptions: pendingOptions?.options ?? null,
    });
    if (patch === null) return;
    const modelOptionsEntry = extractModelOptionsPatchEntry(
      input.environmentId,
      patch.modelDefaultOptions,
    );
    if (modelOptionsEntry !== null) {
      bumpPendingModelOptions(modelOptionsEntry.key, modelOptionsEntry.options);
    }
    void updateSettings({
      environmentId: input.environmentId,
      input: { patch },
    }).finally(() => {
      if (modelOptionsEntry !== null) {
        releasePendingModelOptions(modelOptionsEntry.key);
      }
    });
  };
}
