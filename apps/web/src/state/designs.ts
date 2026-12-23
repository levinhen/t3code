import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { createDesignEnvironmentAtoms } from "@t3tools/client-runtime/state/designs";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import type { Design, DesignBoard, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { serverEnvironment } from "./server";
import { environmentThreadShells } from "./threads";

export const designEnvironment = createDesignEnvironmentAtoms(connectionAtomRuntime);

const NO_DESIGN_ATOM = Atom.make<Design | null>(null).pipe(Atom.withLabel("web-design:none"));
const NO_BOARD_ATOM = Atom.make<DesignBoard | null>(null).pipe(
  Atom.withLabel("web-design-board:none"),
);

const hasDesigns = (get: Atom.AtomContext, ref: ScopedThreadRef) =>
  get(serverEnvironment.configValueAtom(ref.environmentId))?.environment.capabilities.designs ===
  true;

const threadDesignAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const ref = parseThreadKey(key);
    return hasDesigns(get, ref) ? get(designEnvironment.threadDesignAtom(ref)) : null;
  }).pipe(Atom.withLabel(`web-thread-design:${key}`)),
);

const boardAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const ref = parseThreadKey(key);
    return hasDesigns(get, ref) ? get(designEnvironment.boardAtom(ref)) : null;
  }).pipe(Atom.withLabel(`web-design-board:${key}`)),
);

const NO_NAMES: ReadonlyMap<ThreadId, string> = new Map();
/** Names of the screens on the board a thread organizes, by the thread that makes each. */
export const designScreenNamesAtom = Atom.family((key: string) =>
  Atom.make((get): ReadonlyMap<ThreadId, string> => {
    const board = get(boardAtom(key));
    if (board === null || board.threadId !== parseThreadKey(key).threadId) return NO_NAMES;
    return new Map(
      board.screens.flatMap(({ threadId, name }) => (threadId === null ? [] : [[threadId, name]])),
    );
  }).pipe(Atom.withLabel(`web-design-screen-names:${key}`)),
);

const NO_DESIGNS: ReadonlyArray<Design | null> = [];
/** What each screen's sub made so far, in the screens' order; null for one without a sub. */
const boardDesignsAtom = Atom.family((key: string) => {
  let previous = NO_DESIGNS;
  return Atom.make((get): ReadonlyArray<Design | null> => {
    const { environmentId } = parseThreadKey(key);
    const next = (get(boardAtom(key))?.screens ?? []).map(({ threadId }) =>
      threadId === null
        ? null
        : get(designEnvironment.threadDesignAtom(scopeThreadRef(environmentId, threadId))),
    );
    const same =
      next.length === previous.length && next.every((design, index) => design === previous[index]);
    if (!same) previous = next;
    return previous;
  }).pipe(Atom.withLabel(`web-design-board-designs:${key}`));
});

/** Some screen's sub is at work, or waits for an answer in the middle of it. */
const boardWorkingAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const { environmentId } = parseThreadKey(key);
    return (get(boardAtom(key))?.screens ?? []).some(({ threadId }) => {
      if (threadId === null) return false;
      const ref = scopeThreadRef(environmentId, threadId);
      return threadRuntimeIsActive(get(environmentThreadShells.quietThreadShellAtom(ref))?.runtime);
    });
  }).pipe(Atom.withLabel(`web-design-board-working:${key}`)),
);

/** Threads whose conversation the user opened over their design page. */
const conversationShownAtom = Atom.family((key: string) =>
  Atom.make(false).pipe(Atom.keepAlive, Atom.withLabel(`web-design-conversation:${key}`)),
);

export interface DesignSend {
  readonly sending: boolean;
  /** The run that was latest at the last send: until another shows up, that send is starting. */
  readonly sentAfterRun: string | null;
  /** How often the app itself wrote the page. */
  readonly pageReloads: number;
}
/** Shared by everything on screen that shows the same design. */
export const designSendAtom = Atom.family((key: string) =>
  Atom.make<DesignSend>({ sending: false, sentAfterRun: null, pageReloads: 0 }).pipe(
    Atom.withLabel(`web-design-send:${key}`),
  ),
);

/** The design a thread makes, or null. */
export function useThreadDesign(threadRef: ScopedThreadRef | null): Design | null {
  return useAtomValue(threadRef === null ? NO_DESIGN_ATOM : threadDesignAtom(threadKey(threadRef)));
}

/** The board a thread organizes, or makes one screen of; null for any other thread. */
export function useDesignBoard(threadRef: ScopedThreadRef | null): DesignBoard | null {
  return useAtomValue(threadRef === null ? NO_BOARD_ATOM : boardAtom(threadKey(threadRef)));
}

export const useBoardDesigns = (organizer: ScopedThreadRef) =>
  useAtomValue(boardDesignsAtom(threadKey(organizer)));

export const useBoardWorking = (organizer: ScopedThreadRef) =>
  useAtomValue(boardWorkingAtom(threadKey(organizer)));

export type DesignOnScreen =
  | { readonly type: "page"; readonly design: Design }
  | { readonly type: "board"; readonly board: DesignBoard };

/**
 * The design whose page a thread shows; null while its conversation shows instead. A screen of a
 * board is on its organizer's canvas, so the thread that makes it shows its conversation.
 */
export function useDesignOnScreen(threadRef: ScopedThreadRef | null): DesignOnScreen | null {
  const design = useThreadDesign(threadRef);
  const board = useDesignBoard(threadRef);
  const conversation = useAtomValue(
    conversationShownAtom(threadRef === null ? "" : threadKey(threadRef)),
  );
  if (conversation || threadRef === null) return null;
  if (board !== null)
    return board.threadId === threadRef.threadId ? { type: "board", board } : null;
  return design === null ? null : { type: "page", design };
}

export const useShowDesignConversation = (threadRef: ScopedThreadRef) =>
  useAtomSet(conversationShownAtom(threadKey(threadRef)));
