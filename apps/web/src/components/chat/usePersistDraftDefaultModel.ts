import { RegistryContext } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type TaskGroupId,
} from "@t3tools/contracts";
import { planDefaultModelSelectionPatch } from "@t3tools/shared/projectSettings";
import { useContext } from "react";

import { readProject } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

interface PendingDefaultModelWrite {
  readonly count: number;
  readonly selection: ModelSelection;
}

const pendingDefaultModelByScope = new Map<string, PendingDefaultModelWrite>();

function scopeKey(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  taskGroupId: TaskGroupId | null,
): string {
  return taskGroupId != null
    ? `${environmentId}:group:${taskGroupId}`
    : `${environmentId}:project:${projectId ?? ""}`;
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
    });
    if (patch === null) return;
    const nextSelection =
      (taskGroupId !== null ? patch.taskGroupDefaultModels?.[taskGroupId] : null) ??
      (input.projectId !== null
        ? patch.projectSettingsOverrides?.[input.projectId]?.defaultModelSelection
        : null) ??
      input.selection;
    pendingDefaultModelByScope.set(key, {
      count: (pending?.count ?? 0) + 1,
      selection: nextSelection,
    });
    void updateSettings({
      environmentId: input.environmentId,
      input: { patch },
    }).finally(() => {
      const current = pendingDefaultModelByScope.get(key);
      if (!current) return;
      if (current.count <= 1) pendingDefaultModelByScope.delete(key);
      else pendingDefaultModelByScope.set(key, { ...current, count: current.count - 1 });
    });
  };
}
