import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { createDesignEnvironmentAtoms } from "@t3tools/client-runtime/state/designs";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Design, DesignBoard } from "@t3tools/contracts/designs";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";
import { useStableCallback } from "../hooks/useStableCallback";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "./server";
import { environmentThreadShells } from "./threads";

export const designEnvironment = createDesignEnvironmentAtoms(connectionAtomRuntime);

const NO_CANVASES: ReadonlyArray<DesignOnScreen> = [];
const NO_DESIGN_ATOM = Atom.make(NO_CANVASES).pipe(Atom.withLabel("web-design:none"));
const NO_BOARD_ATOM = Atom.make<DesignBoard | null>(null).pipe(
  Atom.withLabel("web-design-board:none"),
);

const hasDesigns = (get: Atom.AtomContext, ref: ScopedThreadRef) =>
  get(serverEnvironment.configValueAtom(ref.environmentId))?.environment.capabilities.designs ===
  true;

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
    const next = (get(boardAtom(key))?.screens ?? []).map(({ threadId, folder }) =>
      threadId === null
        ? null
        : (get(designEnvironment.threadDesignsAtom(scopeThreadRef(environmentId, threadId))).find(
            (design) => design.folder === folder,
          ) ?? null),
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

const DESIGN_VIEW_STORAGE_KEY = "design_thread_views";
const DESIGN_SIDEBAR_OPEN_STORAGE_KEY = "design_canvas_sidebar_open_threads";
const MAX_REMEMBERED_DESIGN_THREADS = 200;

const DesignViews = Schema.Record(
  Schema.String,
  Schema.Struct({
    latest: Schema.String,
    selected: Schema.String,
    conversation: Schema.Boolean,
  }),
);
const EMPTY_VIEWS: typeof DesignViews.Type = {};
const DesignSidebarThreadsSchema = Schema.Array(Schema.String);
const EMPTY_SIDEBAR_THREADS: ReadonlyArray<string> = [];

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

export const canvasOf = (item: DesignOnScreen) => (item.type === "page" ? item.design : item.board);

const canvasesAtom = Atom.family((key: string) =>
  Atom.make((get): ReadonlyArray<DesignOnScreen> => {
    const ref = parseThreadKey(key);
    if (!hasDesigns(get, ref)) return NO_CANVASES;
    const board = get(boardAtom(key));
    // A screen lives on its organizer's board, not in the sub's own conversation.
    const screen = board?.screens.find((item) => item.threadId === ref.threadId);
    const pages = get(designEnvironment.threadDesignsAtom(ref)).filter(
      (design) => design.folder !== screen?.folder,
    );
    const ownsBoard = board !== null && board.threadId === ref.threadId;
    if (pages.length === 0 && !ownsBoard) return NO_CANVASES;
    const canvases: DesignOnScreen[] = pages.map((design) => ({ type: "page", design }));
    if (ownsBoard) {
      const index = pages.findIndex((page) => page.createdAt <= board.createdAt);
      canvases.splice(index < 0 ? pages.length : index, 0, { type: "board", board });
    }
    return canvases;
  }).pipe(Atom.withLabel(`web-thread-designs:${key}`)),
);

export function useThreadCanvases(threadRef: ScopedThreadRef | null) {
  return useAtomValue(threadRef === null ? NO_DESIGN_ATOM : canvasesAtom(threadKey(threadRef)));
}

/** A new /design supersedes the view saved for the previous canvas. */
export function useDesignOnScreen(threadRef: ScopedThreadRef | null): DesignOnScreen | null {
  const canvases = useThreadCanvases(threadRef);
  const [views] = useLocalStorage(DESIGN_VIEW_STORAGE_KEY, EMPTY_VIEWS, DesignViews);
  const latest = canvases[0];
  if (!threadRef || !latest) return null;
  const view = views[threadKey(threadRef)];
  if (view?.latest !== canvasOf(latest).folder) return latest;
  if (view.conversation) return null;
  return canvases.find((item) => canvasOf(item).folder === view.selected) ?? latest;
}

export function setDesignConversationShown(
  threadRef: ScopedThreadRef,
  conversation: boolean,
  folder?: string,
): void {
  const key = threadKey(threadRef);
  const first = appAtomRegistry.get(canvasesAtom(key))[0];
  const latest = conversation && folder ? folder : first ? canvasOf(first).folder : folder;
  if (!latest) return;
  writeLocalStorageValue(
    DESIGN_VIEW_STORAGE_KEY,
    (stored) => {
      const entries = Object.entries(stored).filter(([id]) => id !== key);
      const previous = stored[key];
      const selected = folder ?? (previous?.latest === latest ? previous.selected : latest);
      entries.push([key, { latest, selected, conversation }]);
      return Object.fromEntries(entries.slice(-MAX_REMEMBERED_DESIGN_THREADS));
    },
    EMPTY_VIEWS,
    DesignViews,
    { keepRejected: true },
  );
}

export function useShowDesignConversation(threadRef: ScopedThreadRef) {
  return useStableCallback((shown: boolean, folder?: string) =>
    setDesignConversationShown(threadRef, shown, folder),
  );
}

/** Whether the user opened the thread list while on this thread's design canvas. */
export function isDesignSidebarOpen(threadRef: ScopedThreadRef): boolean {
  return readLocalStorageValue(
    DESIGN_SIDEBAR_OPEN_STORAGE_KEY,
    EMPTY_SIDEBAR_THREADS,
    DesignSidebarThreadsSchema,
  ).includes(threadKey(threadRef));
}

export function setDesignSidebarOpen(threadRef: ScopedThreadRef, open: boolean): void {
  const key = threadKey(threadRef);
  writeLocalStorageValue(
    DESIGN_SIDEBAR_OPEN_STORAGE_KEY,
    (stored) => {
      const without = stored.filter((entry) => entry !== key);
      return open ? [...without, key].slice(-MAX_REMEMBERED_DESIGN_THREADS) : without;
    },
    EMPTY_SIDEBAR_THREADS,
    DesignSidebarThreadsSchema,
  );
}
