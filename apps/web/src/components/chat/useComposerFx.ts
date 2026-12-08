import { type KeyboardEvent, type PointerEvent, type RefObject, useRef } from "react";

import {
  type ComposerFxKind,
  type ComposerFxPoint,
  playComposerFx,
  readCaretPoint,
  readCenterPoint,
} from "./composerShaderFx";

/** Controls keep their own press feedback; only the editor and the card's empty space ripple. */
const NO_RIPPLE_TARGETS =
  'button, a[href], input, select, label, [role="button"], [role="menuitem"], [role="option"], [role="combobox"], [role="switch"], [role="slider"], [role="tab"], [role="checkbox"]';
/** An IME commit also shortens the text, so only a delete key marks a change as an erase. */
const DELETE_KEY_WINDOW_MS = 150;

/** Wires the composer's shader effects; `hostRef` is the layer over the card that holds the canvas. */
export function useComposerFx(hostRef: RefObject<HTMLElement | null>) {
  const lastDeleteKeyAtRef = useRef(Number.NEGATIVE_INFINITY);
  const form = () => hostRef.current?.closest("form") ?? null;
  const caret = (): ComposerFxPoint | undefined => {
    const anchor = window.getSelection()?.anchorNode;
    return anchor && form()?.contains(anchor) ? readCaretPoint() : undefined;
  };
  return {
    play: (kind: ComposerFxKind) => playComposerFx(hostRef.current, kind),
    playSend: () =>
      playComposerFx(
        hostRef.current,
        "send",
        readCenterPoint([...(form()?.querySelectorAll('button[type="submit"]') ?? [])].at(-1)),
      ),
    onTextChange: (previous: string, next: string) => {
      if (!form()?.contains(document.activeElement)) return;
      const kind: ComposerFxKind =
        previous.trim() === "" && next.trim() !== ""
          ? "input"
          : next.length < previous.length &&
              performance.now() - lastDeleteKeyAtRef.current < DELETE_KEY_WINDOW_MS
            ? "erase"
            : "type";
      playComposerFx(hostRef.current, kind, caret);
    },
    onKeyDownCapture: (event: KeyboardEvent) => {
      if (event.key === "Backspace" || event.key === "Delete") {
        lastDeleteKeyAtRef.current = event.timeStamp;
      }
    },
    onPointerDown: (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0) return;
      if (!(event.target instanceof Element) || event.target.closest(NO_RIPPLE_TARGETS)) return;
      playComposerFx(hostRef.current, "press", { x: event.clientX, y: event.clientY });
    },
  };
}
