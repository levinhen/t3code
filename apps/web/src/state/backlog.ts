import { useAtomValue } from "@effect/atom-react";
import {
  createBacklogEnvironmentAtoms,
  type EnvironmentBacklogItem,
} from "@t3tools/client-runtime/state/backlog";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSummaries } from "./presentation";

export type { EnvironmentBacklogItem };

export const backlogEnvironment = createBacklogEnvironmentAtoms(
  connectionAtomRuntime,
  environmentSummaries.connectedEnvironmentIdsAtom,
);

export function useBacklogItems() {
  return useAtomValue(backlogEnvironment.allItemsAtom);
}

export function useNextStepOffers() {
  return useAtomValue(backlogEnvironment.allNextStepOffersAtom);
}
