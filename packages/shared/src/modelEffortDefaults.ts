import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerSettings } from "@t3tools/contracts/settings";

type EffortSettings = Pick<ServerSettings, "modelEffortDefaults">;

/** The effort the user fixed for this model in Settings, or undefined while it follows the last one used. */
export function modelEffortDefault(
  settings: EffortSettings,
  selection: Pick<ModelSelection, "instanceId" | "model">,
): ProviderOptionSelection | undefined {
  const byModel = Object.hasOwn(settings.modelEffortDefaults, selection.instanceId)
    ? settings.modelEffortDefaults[selection.instanceId]
    : undefined;
  return byModel !== undefined && Object.hasOwn(byModel, selection.model)
    ? byModel[selection.model]
    : undefined;
}

/** A remembered or default selection, with the model's fixed effort in place of the one it carries. */
export function withModelEffortDefault(
  settings: EffortSettings,
  selection: ModelSelection,
): ModelSelection {
  const effort = modelEffortDefault(settings, selection);
  const options = selection.options ?? [];
  const current = options.find((option) => option.id === effort?.id);
  if (effort === undefined || current?.value === effort.value) return selection;
  return {
    ...selection,
    options: current
      ? options.map((option) => (option === current ? effort : option))
      : [...options, effort],
  };
}

/** An explicit selection, with the model's fixed effort only when it names none itself. */
export function withMissingModelEffort(
  settings: EffortSettings,
  selection: ModelSelection,
): ModelSelection {
  const effort = modelEffortDefault(settings, selection);
  return selection.options?.some((option) => option.id === effort?.id)
    ? selection
    : withModelEffortDefault(settings, selection);
}
