import { useAtomValue } from "@effect/atom-react";
import { frequentComposerModels } from "@t3tools/client-runtime/frequent-composer-models";
import { isProviderSnapshotPickerReady } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FrequentModels } from "@t3tools/contracts/frequentModels";
import type { ServerProvider } from "@t3tools/contracts/server";
import { foldSearchText } from "@t3tools/shared/path";
import { AsyncResult, Atom } from "effect/reactivity";

import type { ModelOption } from "../../lib/modelOptions";
import { serverEnvironment } from "../../state/server";
import type { ComposerCommandItem } from "./ComposerCommandPopover";

const NONE: FrequentModels = [];
const NO_ENVIRONMENT_ATOM = Atom.make(AsyncResult.initial<FrequentModels>());

/** The models this machine's threads use, most used first; empty until its server answers. */
export function useFrequentModels(environmentId: EnvironmentId | null): FrequentModels {
  const result = useAtomValue(
    environmentId === null
      ? NO_ENVIRONMENT_ATOM
      : serverEnvironment.frequentModels({ environmentId, input: {} }),
  );
  return AsyncResult.isSuccess(result) ? result.value : NONE;
}

/** The model rows a bare `@` opens with. */
export function frequentModelItems(input: {
  readonly frequent: FrequentModels;
  readonly options: ReadonlyArray<ModelOption>;
  readonly providers: ReadonlyArray<ServerProvider>;
}): ComposerCommandItem[] {
  return frequentComposerModels(input.frequent, (instanceId, model) => {
    const provider = input.providers.find((provider) => provider.instanceId === instanceId);
    const option = input.options.find(
      (option) => option.selection.instanceId === instanceId && option.slug === model,
    );
    if (provider === undefined || !isProviderSnapshotPickerReady(provider)) return undefined;
    if (option === undefined || option.isUnavailable || option.isHidden) return undefined;
    return { instanceId, model, driverKind: provider.driver, option };
  }).map(({ option }) => ({
    id: `model:${option.key}`,
    type: "model",
    option,
    label: option.label,
    description: option.subtitle
      ? `${option.providerLabel} · ${option.subtitle}`
      : option.providerLabel,
    modelSearchText: foldSearchText(
      [
        option.label,
        option.slug,
        option.subtitle,
        option.providerDriver,
        option.providerLabel,
      ].join(" "),
    ),
  }));
}
