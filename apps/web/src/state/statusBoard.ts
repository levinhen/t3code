import { useAtomValue } from "@effect/atom-react";
import { minuteTick } from "@t3tools/client-runtime/clock";
import { buildStatusBoard, statusNeedsYouCount } from "@t3tools/client-runtime/state/status-board";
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

export const statusNeedsYouCountAtom = Atom.make((get) =>
  statusNeedsYouCount(get(statusBoardAtom)),
).pipe(Atom.withLabel("web-status-board:needs-you-count"));

export function useStatusBoard() {
  return useAtomValue(statusBoardAtom);
}

export function useStatusNeedsYouCount() {
  return useAtomValue(statusNeedsYouCountAtom);
}
