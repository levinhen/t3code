import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { createTurnTranslationAtoms } from "@t3tools/client-runtime/state/turn-translation";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

export const turnTranslation = createTurnTranslationAtoms(connectionAtomRuntime);

const AUTO_TRANSLATE_STORAGE_KEY = "t3code:auto-translate-threads";

function readAutoTranslateThreads(): ReadonlySet<string> {
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(AUTO_TRANSLATE_STORAGE_KEY) ?? "[]",
    );
    return new Set(Array.isArray(stored) ? stored.filter((key) => typeof key === "string") : []);
  } catch {
    return new Set();
  }
}

/** Kept on this device, like the UI language the messages are translated into. */
const autoTranslateThreadsAtom = Atom.make(
  typeof window === "undefined" ? new Set<string>() : readAutoTranslateThreads(),
).pipe(Atom.keepAlive);

/** Whether the thread translates each agent message once it is written. */
export const threadAutoTranslateAtom = Atom.family((threadKey: string) =>
  Atom.make((get) => get(autoTranslateThreadsAtom).has(threadKey)),
);

export function setThreadAutoTranslate(ref: ScopedThreadRef, enabled: boolean) {
  const key = scopedThreadKey(ref);
  const next = new Set(appAtomRegistry.get(autoTranslateThreadsAtom));
  if (enabled) next.add(key);
  else next.delete(key);
  appAtomRegistry.set(autoTranslateThreadsAtom, next);
  try {
    window.localStorage.setItem(AUTO_TRANSLATE_STORAGE_KEY, JSON.stringify([...next]));
  } catch {
    // Storage can be full or blocked; the switch still holds until reload.
  }
}

/** The thread menu's auto-translate switch, offered where this connection may translate. */
export function threadAutoTranslateMenuState(ref: ScopedThreadRef) {
  return appAtomRegistry.get(turnTranslation.translate.permissionAtom(ref.environmentId))
    ? { autoTranslate: appAtomRegistry.get(threadAutoTranslateAtom(scopedThreadKey(ref))) }
    : {};
}

export function runThreadAutoTranslateMenuAction(action: string, ref: ScopedThreadRef): boolean {
  if (action !== "auto-translate") return false;
  setThreadAutoTranslate(ref, !appAtomRegistry.get(threadAutoTranslateAtom(scopedThreadKey(ref))));
  return true;
}
