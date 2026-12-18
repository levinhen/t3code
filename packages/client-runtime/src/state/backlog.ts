import { WS_METHODS, type BacklogItem, type EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import { nextStepOffersByThread } from "./statusBoard.ts";

export interface EnvironmentBacklogItem {
  readonly environmentId: EnvironmentId;
  readonly item: BacklogItem;
}

export function createBacklogEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>,
) {
  /** The To start list, newest first. */
  const items = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:backlog",
    tag: WS_METHODS.backlogSubscribe,
  });
  /** Next steps left open by each thread's latest run, which split the status board's idle threads. */
  const nextStepOffers = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:next-step-offers",
    tag: WS_METHODS.threadsSubscribeNextStepOffers,
  });
  // A server without a backlog (an older or upstream build) fails these subscriptions; its
  // environment then just has none.
  return {
    items,
    nextStepOffers,
    /** Every connected environment's To start items, newest first. */
    allItemsAtom: Atom.make((get): ReadonlyArray<EnvironmentBacklogItem> =>
      get(connectedEnvironmentIdsAtom)
        .flatMap((environmentId) => {
          const result = get(items({ environmentId, input: {} }));
          return AsyncResult.isSuccess(result)
            ? result.value.items.map((item) => ({ environmentId, item }))
            : [];
        })
        .sort((left, right) => right.item.createdAt.localeCompare(left.item.createdAt)),
    ).pipe(Atom.withLabel("environment-data:backlog:all")),
    /** Open next-step offers across connected environments, by scoped thread key. */
    allNextStepOffersAtom: Atom.make((get) =>
      nextStepOffersByThread(
        get(connectedEnvironmentIdsAtom).map((environmentId) => {
          const result = get(nextStepOffers({ environmentId, input: {} }));
          return {
            environmentId,
            offers: AsyncResult.isSuccess(result) ? result.value.offers : [],
          };
        }),
      ),
    ).pipe(Atom.withLabel("environment-data:next-step-offers:all")),
    add: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:backlog:add",
      tag: WS_METHODS.backlogAdd,
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:backlog:remove",
      tag: WS_METHODS.backlogRemove,
    }),
  };
}
