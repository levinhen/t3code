import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import {
  type createMobilePreferencesState,
  mobilePreferencesAtom,
  saveMobilePreferences,
} from "./preferences";

type PreferencesState = Pick<
  ReturnType<typeof createMobilePreferencesState>,
  "preferencesAtom" | "savePreferences"
>;

/**
 * Which threads translate each agent message once it is written. Kept on this device, like the
 * UI language the messages are translated into.
 */
export function createThreadAutoTranslateState(preferences: PreferencesState) {
  const enabledFamily = Atom.family((threadKey: string) =>
    Atom.make((get) => {
      const stored = get(preferences.preferencesAtom);
      return (
        AsyncResult.isSuccess(stored) &&
        (stored.value.autoTranslateThreads ?? []).includes(threadKey)
      );
    }),
  );
  const enabledAtom = (ref: ScopedThreadRef) => enabledFamily(scopedThreadKey(ref));

  const set = (registry: AtomRegistry.AtomRegistry, ref: ScopedThreadRef, enabled: boolean) => {
    const key = scopedThreadKey(ref);
    return runAtomCommand(registry, preferences.savePreferences, {
      transform: (current) => {
        const others = (current.autoTranslateThreads ?? []).filter((other) => other !== key);
        return { autoTranslateThreads: enabled ? [...others, key] : others };
      },
    });
  };

  const toggle = (registry: AtomRegistry.AtomRegistry, ref: ScopedThreadRef) =>
    set(registry, ref, !registry.get(enabledAtom(ref)));

  return { enabledAtom, set, toggle };
}

export const threadAutoTranslate = createThreadAutoTranslateState({
  preferencesAtom: mobilePreferencesAtom,
  savePreferences: saveMobilePreferences,
});
