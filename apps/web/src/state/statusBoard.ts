import { useAtomValue } from "@effect/atom-react";
import { minuteTick } from "@t3tools/client-runtime/clock";
import { isBacklogReminderDue } from "@t3tools/client-runtime/state/backlog";
import {
  buildStatusBoard,
  nextNeedsYouOrder,
  statusNeedsYouCount,
} from "@t3tools/client-runtime/state/status-board";
import { threadListLayoutTime } from "@t3tools/client-runtime/state/thread-list";
import { Atom } from "effect/reactivity";

import { backlogEnvironment } from "./backlog";
import { environmentThreadShells } from "./threads";

const minuteAtom = Atom.make((get) => {
  get.addFinalizer(minuteTick.subscribe(() => get.setSelf(minuteTick.getSnapshot())));
  return minuteTick.getSnapshot();
}).pipe(Atom.withLabel("web-status-board:minute"));

// The board reads the clock only to wake snoozes, so the minute it sees moves only when one does.
const boardTimeAtom = Atom.make((get) =>
  threadListLayoutTime({
    threads: get(environmentThreadShells.quietThreadShellsAtom),
    now: `${get(minuteAtom)}:00.000Z`,
    searchQuery: "",
  }),
).pipe(Atom.withLabel("web-status-board:time"));

/** The Status board, shared by the Status page, the sidebar's Status button and the app badge. */
export const statusBoardAtom = Atom.make((get) =>
  buildStatusBoard({
    threads: get(environmentThreadShells.quietThreadShellsAtom),
    delegatedUnderParent: get(environmentThreadShells.delegatedUnderParentAtom),
    idleSubagents: get(environmentThreadShells.idleSubagentsAtom),
    hiddenThreadKeys: get(environmentThreadShells.hiddenThreadKeysAtom),
    nextSteps: get(backlogEnvironment.allNextStepOffersAtom),
    now: get(boardTimeAtom),
  }),
).pipe(Atom.withLabel("web-status-board"));

/** To start items whose reminder has come. */
export const dueBacklogCountAtom = Atom.make((get) => {
  const nowMs = Date.parse(`${get(minuteAtom)}:00.000Z`);
  return get(backlogEnvironment.allItemsAtom).filter((entry) =>
    isBacklogReminderDue(entry.item, nowMs),
  ).length;
}).pipe(Atom.withLabel("web-status-board:due-backlog-count"));

/** Threads that need the user or just finished, and To start items whose reminder has come. */
export const statusNeedsYouCountAtom = Atom.make(
  (get) => statusNeedsYouCount(get(statusBoardAtom)) + get(dueBacklogCountAtom),
).pipe(Atom.withLabel("web-status-board:needs-you-count"));

/** How many threads besides the open one "next needs you" would visit. */
export const nextNeedsYouOthersCountAtom = Atom.family((currentKey: string | null) =>
  Atom.make(
    (get) => nextNeedsYouOrder(get(statusBoardAtom)).filter((key) => key !== currentKey).length,
  ).pipe(Atom.withLabel("web-status-board:next-needs-you-others")),
);

export function useStatusBoard() {
  return useAtomValue(statusBoardAtom);
}

export function useStatusNeedsYouCount() {
  return useAtomValue(statusNeedsYouCountAtom);
}
