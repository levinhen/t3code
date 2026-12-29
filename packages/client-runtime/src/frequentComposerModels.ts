import type { FrequentModels } from "@t3tools/contracts/frequentModels";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";

const FREQUENT_MODEL_LIMIT = 3;

export interface FrequentModelChoice {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly driverKind: ProviderDriverKind;
}

/** Two accounts of one provider are one subscription; every registry agent is its own. */
const subscriptionOf = ({ driverKind, instanceId }: FrequentModelChoice): string =>
  driverKind === "acpRegistry" ? instanceId : driverKind;

/** The models a bare `@` opens with: the most used one of each subscription. */
export function frequentComposerModels<T extends FrequentModelChoice>(
  frequent: FrequentModels,
  /** The model as the client offers it now, if it still does. */
  offer: (instanceId: ProviderInstanceId, model: string) => T | undefined,
): T[] {
  const picks = new Map<string, T>();
  for (const { instanceId, model } of frequent) {
    const choice = offer(instanceId, model);
    if (choice === undefined || picks.has(subscriptionOf(choice))) continue;
    picks.set(subscriptionOf(choice), choice);
  }
  return [...picks.values()].slice(0, FREQUENT_MODEL_LIMIT);
}
