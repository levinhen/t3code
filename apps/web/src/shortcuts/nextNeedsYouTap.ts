import { useAtomValue } from "@effect/atom-react";

import { getClientSettings, useClientSettings } from "../hooks/useSettings";
import { shortcutLabelForCommand } from "../keybindings";
import { isMacPlatform } from "../lib/utils";
import { primaryServerKeybindingsAtom } from "../state/server";
import {
  blockConfirmationShortcut,
  isInsideKeybindingCapture,
  runMainWindowCommand,
} from "./dispatcher";
import { createCommandShiftTap } from "./nextNeedsYouTap.logic";

/**
 * Tapping Command+Shift runs `thread.nextNeedsYou`. Keybindings need a key besides modifiers,
 * so this sits beside the command's own shortcut. macOS only: Ctrl+Shift switches the keyboard
 * layout on Windows.
 */
export function startNextNeedsYouTap(view: Window = window, onRun?: () => void): () => void {
  if (!isMacPlatform(navigator.platform)) return () => {};
  const tap = createCommandShiftTap();
  const onKeyDown = (event: KeyboardEvent) => tap.keydown(event, performance.now());
  const onKeyUp = (event: KeyboardEvent) => {
    if (!tap.keyup(event, performance.now())) return;
    if (!getClientSettings().nextNeedsYouTapEnabled) return;
    if (isInsideKeybindingCapture(event.target) || blockConfirmationShortcut(event)) return;
    // The command consumes its event; editors and terminals still need this release to see the
    // modifiers go up.
    if (runMainWindowCommand("thread.nextNeedsYou", new KeyboardEvent("keydown"))) onRun?.();
  };
  view.addEventListener("keydown", onKeyDown, true);
  view.addEventListener("keyup", onKeyUp, true);
  view.addEventListener("pointerdown", tap.reset, true);
  view.addEventListener("blur", tap.reset);
  return () => {
    view.removeEventListener("keydown", onKeyDown, true);
    view.removeEventListener("keyup", onKeyUp, true);
    view.removeEventListener("pointerdown", tap.reset, true);
    view.removeEventListener("blur", tap.reset);
  };
}

/** The tap when it is on, else the command's own shortcut. */
export function useNextNeedsYouShortcutLabel(): string | null {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const tapEnabled = useClientSettings((settings) => settings.nextNeedsYouTapEnabled);
  return tapEnabled && isMacPlatform(navigator.platform)
    ? "⇧⌘"
    : shortcutLabelForCommand(keybindings, "thread.nextNeedsYou");
}
