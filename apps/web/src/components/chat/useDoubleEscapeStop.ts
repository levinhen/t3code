import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useEffectEvent } from "react";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { useClientSettings } from "../../hooks/useSettings";
import { recordBehavior } from "../../state/behaviorLog";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "./composerFocusRedirect";
import { createDoubleEscape } from "./doubleEscapeStop.logic";
import { isSideChatShortcutTarget } from "./useChatShortcuts";

/** Pressing Escape twice quickly in a chat stops its running turn. */
export function useDoubleEscapeStop(input: {
  readonly enabled: boolean;
  readonly thread: ScopedThreadRef | null;
  readonly canStop: () => boolean;
  /** Whether the focused surface (an editor, the terminal, find) keeps Escape for itself. */
  readonly ownedElsewhere: (target: EventTarget | null) => boolean;
  readonly stop: () => void;
}) {
  const settingEnabled = useClientSettings((client) => client.doubleEscapeStopEnabled);
  const enabled = input.enabled && settingEnabled;
  const isFree = useEffectEvent(
    (event: KeyboardEvent) =>
      !event.repeat &&
      !event.isComposing &&
      event.keyCode !== 229 &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      input.canStop() &&
      !isCommandPaletteOpen() &&
      !isSideChatShortcutTarget(event.target) &&
      !(event.target instanceof Element && event.target.closest("[data-keybinding-capture]")) &&
      document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) === null &&
      !input.ownedElsewhere(event.target),
  );
  const stop = useEffectEvent((target: EventTarget | null) => {
    input.stop();
    recordBehavior("double_esc_stop.triggered", {
      thread: input.thread,
      data: { inComposer: target instanceof Element && target.closest(".ProseMirror") !== null },
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the window keyboard listeners that detect the double press
  useEffect(() => {
    if (!enabled) return;
    const presses = createDoubleEscape();
    const onKeyDownCapture = (event: KeyboardEvent) =>
      presses.capture(event.key, event.key === "Escape" && isFree(event));
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // ProseMirror prevents every Escape; the composer stops propagation when it uses one.
      const used =
        event.defaultPrevented &&
        !(event.target instanceof Element && event.target.closest(".ProseMirror"));
      if (!presses.bubble(used, performance.now())) return;
      event.preventDefault();
      stop(event.target);
    };
    const onReset = () => presses.reset();
    window.addEventListener("keydown", onKeyDownCapture, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onReset, true);
    window.addEventListener("blur", onReset);
    return () => {
      window.removeEventListener("keydown", onKeyDownCapture, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onReset, true);
      window.removeEventListener("blur", onReset);
    };
  }, [enabled]);
}
