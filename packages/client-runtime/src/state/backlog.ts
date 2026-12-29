import type { BacklogItem } from "@t3tools/contracts/backlog";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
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

/** Whether the item's reminder time has come. */
export function isBacklogReminderDue(item: BacklogItem, nowMs: number): boolean {
  return item.remindAt != null && Date.parse(item.remindAt) <= nowMs;
}

/**
 * Items whose reminder has come, soonest due first, and the rest of the To start list in its
 * order. An item with a reminder still ahead stays in the rest.
 */
export function splitDueBacklogItems(
  entries: ReadonlyArray<EnvironmentBacklogItem>,
  nowMs: number,
): {
  readonly due: ReadonlyArray<EnvironmentBacklogItem>;
  readonly rest: ReadonlyArray<EnvironmentBacklogItem>;
} {
  const due = entries.filter((entry) => isBacklogReminderDue(entry.item, nowMs));
  if (due.length === 0) return { due, rest: entries };
  return {
    due: due.sort((left, right) =>
      (left.item.remindAt ?? "").localeCompare(right.item.remindAt ?? ""),
    ),
    rest: entries.filter((entry) => !isBacklogReminderDue(entry.item, nowMs)),
  };
}

const reminderKey = ({ environmentId, item }: EnvironmentBacklogItem) =>
  `${environmentId}:${item.id}:${item.remindAt ?? ""}`;

/**
 * Items whose reminder came while they were watched, and the state to compare with next time.
 * An item first seen already due stays quiet: its time passed while nobody was looking, and the
 * Status page and badge still show it. Moving a reminder starts it over.
 */
export function newlyDueBacklogItems(
  previous: ReadonlyMap<string, boolean>,
  entries: ReadonlyArray<EnvironmentBacklogItem>,
  nowMs: number,
): {
  readonly due: ReadonlyArray<EnvironmentBacklogItem>;
  readonly next: Map<string, boolean>;
} {
  const next = new Map<string, boolean>();
  const due: EnvironmentBacklogItem[] = [];
  for (const entry of entries) {
    if (entry.item.remindAt == null) continue;
    const key = reminderKey(entry);
    const isDue = isBacklogReminderDue(entry.item, nowMs);
    if (isDue && previous.get(key) === false) due.push(entry);
    next.set(key, isDue);
  }
  return { due, next };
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
    setReminder: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:backlog:set-reminder",
      tag: WS_METHODS.backlogSetReminder,
    }),
  };
}
