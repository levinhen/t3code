import { useAtomValue } from "@effect/atom-react";
import { frequentComposerModels } from "@t3tools/client-runtime/frequent-composer-models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FrequentModels } from "@t3tools/contracts/frequentModels";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { foldSearchText } from "@t3tools/shared/path";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { serverEnvironment } from "~/state/server";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import type { ComposerCommandItem } from "./ComposerCommandMenu";
import { getDisplayModelName, type ModelEsque } from "./providerIconUtils";

const NONE: FrequentModels = [];

/** The models this machine's threads use, most used first; empty until its server answers. */
export function useFrequentModels(environmentId: EnvironmentId): FrequentModels {
  const result = useAtomValue(serverEnvironment.frequentModels({ environmentId, input: {} }));
  return AsyncResult.isSuccess(result) ? result.value : NONE;
}

/** The model rows a bare `@` opens with. */
export function frequentModelItems(input: {
  readonly frequent: FrequentModels;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
}) {
  return frequentComposerModels(
    input.frequent,
    (instanceId, model): Extract<ComposerCommandItem, { type: "model" }> | undefined => {
      const entry = input.instanceEntries.find((entry) => entry.instanceId === instanceId);
      const option = input.modelOptionsByInstance
        .get(instanceId)
        ?.find((option) => option.slug === model);
      if (entry === undefined || !isProviderInstancePickerReady(entry)) return undefined;
      if (option === undefined || option.isUnavailable) return undefined;
      return {
        id: `model:${instanceId}:${model}`,
        type: "model",
        instanceId,
        model,
        driverKind: entry.driverKind,
        providerDisplayName: entry.displayName,
        acpRegistryAgentId: entry.acpRegistryAgentId,
        acpRegistryIconUrl: entry.acpRegistryIconUrl,
        label: getDisplayModelName(option),
        description: option.subProvider ?? entry.displayName,
        modelSearchText: foldSearchText(
          [
            option.name,
            option.shortName,
            option.slug,
            option.subProvider,
            entry.driverKind,
            entry.displayName,
          ].join(" "),
        ),
      };
    },
  );
}
