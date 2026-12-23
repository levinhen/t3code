import type { FrequentModels, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";

const FREQUENT_MODEL_LIMIT = 3;

export interface FrequentModelChoice {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly driverKind: ProviderDriverKind;
}

/** Two accounts of one provider are one subscription; every registry agent is its own. */
const subscriptionOf = ({ driverKind, instanceId }: FrequentModelChoice): string =>
  driverKind === "acpRegistry" ? instanceId : driverKind;

/**
 * The models a bare `@` opens with: the most used one of each subscription. Naming the model the
 * composer already sends to does nothing, so it is left out and its subscription comes last.
 */
export function frequentComposerModels<T extends FrequentModelChoice>(
  frequent: FrequentModels,
  current: FrequentModelChoice,
  /** The model as the client offers it now, if it still does. */
  offer: (instanceId: ProviderInstanceId, model: string) => T | undefined,
): T[] {
  const picks = new Map<string, T>();
  for (const { instanceId, model } of frequent) {
    if (instanceId === current.instanceId && model === current.model) continue;
    const choice = offer(instanceId, model);
    if (choice === undefined || picks.has(subscriptionOf(choice))) continue;
    picks.set(subscriptionOf(choice), choice);
  }
  const own = picks.get(subscriptionOf(current));
  const others = [...picks.values()].filter((choice) => choice !== own);
  return (own === undefined ? others : [...others, own]).slice(0, FREQUENT_MODEL_LIMIT);
}
