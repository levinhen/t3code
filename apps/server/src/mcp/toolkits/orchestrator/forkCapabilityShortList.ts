import type { OrchestratorMcpCapabilitiesInput, OrchestratorMcpCapabilitiesResult } from "@t3tools/contracts/orchestratorMcp";

type Provider = OrchestratorMcpCapabilitiesResult["providers"][number];

/**
 * Once the user has favorites, the default list holds only favorites and the caller's own model;
 * `search` still reaches the rest. Providers that cannot run a task list no models, and options
 * with a single value are dropped because they offer no choice.
 */
export function forkCapabilityShortList(
  result: OrchestratorMcpCapabilitiesResult,
  input: OrchestratorMcpCapabilitiesInput,
): OrchestratorMcpCapabilitiesResult {
  const usable = result.providers.filter((provider) => provider.canRunChildTask);
  const favoritesOnly =
    input.search === undefined &&
    usable.some((provider) => provider.models.some((model) => model.favorite === true));
  const shorten = (provider: Provider): Provider => {
    const { omittedModels, models, ...rest } = provider;
    if (!provider.canRunChildTask) return { ...rest, models: [] };
    const kept = favoritesOnly
      ? models.filter(
          (model) =>
            model.favorite === true ||
            (provider.providerInstanceId === result.inheritedProviderInstanceId &&
              model.id === result.inheritedModel),
        )
      : models;
    const omitted = (omittedModels ?? 0) + models.length - kept.length;
    return {
      ...rest,
      models: kept.map(({ options, ...model }) => {
        const choices = options?.filter((option) => option.values.length > 1);
        return choices === undefined || choices.length === 0
          ? model
          : { ...model, options: choices };
      }),
      ...(omitted === 0 ? {} : { omittedModels: omitted }),
    };
  };
  return { ...result, providers: result.providers.map(shorten) };
}
