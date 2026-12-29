import {
  isReasoningControl,
  isReasoningSelect,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings, UnifiedSettings } from "@t3tools/contracts/settings";
import { modelEffortDefault } from "@t3tools/shared/modelEffortDefaults";

import { getAppModelOptionsForInstance } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";

export interface ModelEffortRow {
  readonly entry: ProviderInstanceEntry;
  readonly slug: string;
  readonly name: string;
  readonly control: ProviderOptionDescriptor;
}

export interface ModelEffortGroup {
  /** Null for the favorites, which come from every provider. */
  readonly entry: ProviderInstanceEntry | null;
  readonly rows: ReadonlyArray<ModelEffortRow>;
}

/** Every model the picker offers that has an effort to set: favorites first, then by provider. */
export function groupModelEffortRows(
  settings: UnifiedSettings,
  entries: ReadonlyArray<ProviderInstanceEntry>,
): ReadonlyArray<ModelEffortGroup> {
  const favorites: Array<ModelEffortRow> = [];
  const groups = entries.flatMap((entry): Array<ModelEffortGroup> => {
    if (!entry.enabled || !entry.isAvailable) return [];
    const rows = getAppModelOptionsForInstance(settings, entry).flatMap(
      ({ slug, name }): Array<ModelEffortRow> => {
        const descriptors =
          entry.models.find((model) => model.slug === slug)?.capabilities?.optionDescriptors ?? [];
        const control =
          descriptors.find(isReasoningSelect) ?? descriptors.find(isReasoningControl) ?? null;
        return control ? [{ entry, slug, name, control }] : [];
      },
    );
    const isFavorite = (row: ModelEffortRow) =>
      settings.favorites.some(
        (favorite) => favorite.provider === entry.instanceId && favorite.model === row.slug,
      );
    favorites.push(...rows.filter(isFavorite));
    const others = rows.filter((row) => !isFavorite(row));
    return others.length > 0 ? [{ entry, rows: others }] : [];
  });
  return favorites.length > 0 ? [{ entry: null, rows: favorites }, ...groups] : groups;
}

/** Selects speak strings; a model that only turns thinking on or off gets those two. */
export function effortChoices(
  control: ProviderOptionDescriptor,
): ReadonlyArray<{ readonly id: string; readonly label: string | null }> {
  return control.type === "select"
    ? selectableProviderOptionChoices(control).map(({ id, label }) => ({ id, label }))
    : [
        { id: "true", label: null },
        { id: "false", label: null },
      ];
}

/** The effort each environment fixed for the model; null where it follows the last one used. */
export function fixedEffort(
  targets: ReadonlyArray<{ readonly settings: ServerSettings }>,
  row: ModelEffortRow,
): { readonly value: string | null; readonly mixed: boolean } {
  const values = targets.map((target) => {
    const effort = modelEffortDefault(target.settings, {
      instanceId: row.entry.instanceId,
      model: row.slug,
    });
    return effort?.id === row.control.id ? String(effort.value) : null;
  });
  return {
    value: values[0] ?? null,
    mixed: values.some((value) => value !== values[0]),
  };
}

export function effortPatch(row: ModelEffortRow, value: string | null) {
  const { id, type } = row.control;
  return {
    modelEffortDefaults: {
      [row.entry.instanceId]: {
        [row.slug]:
          value === null ? null : { id, value: type === "boolean" ? value === "true" : value },
      },
    },
  };
}

/** Clears every fixed effort, including those of models no provider lists anymore. */
export function clearEffortsPatch(targets: ReadonlyArray<{ readonly settings: ServerSettings }>) {
  const modelEffortDefaults: Record<ProviderInstanceId, Record<string, null>> = {};
  for (const { settings } of targets) {
    for (const [instanceId, byModel] of Object.entries(settings.modelEffortDefaults)) {
      const key = instanceId as ProviderInstanceId;
      modelEffortDefaults[key] = {
        ...modelEffortDefaults[key],
        ...Object.fromEntries(Object.keys(byModel).map((model) => [model, null])),
      };
    }
  }
  return { modelEffortDefaults };
}

export function countFixedEfforts(settings: ServerSettings): number {
  return Object.values(settings.modelEffortDefaults).reduce(
    (total, byModel) => total + Object.keys(byModel).length,
    0,
  );
}
