import type { ModelSelection } from "@t3tools/contracts/modelSelection";

export type ModelRef = Pick<ModelSelection, "instanceId" | "model">;

const TAP_MAX_MS = 300;

const sameModel = (a: ModelRef, b: ModelRef) =>
  a.instanceId === b.instanceId && a.model === b.model;

/**
 * The scope's own default unless the composer already shows it, then the global default.
 * Null when the scope has no default of its own to swap with.
 */
export function resolveDefaultModelSwapTarget(input: {
  readonly shown: ModelRef | null;
  readonly scopeDefault: ModelRef | null;
  readonly globalDefault: ModelRef | null;
}): ModelRef | null {
  const { shown, scopeDefault, globalDefault } = input;
  if (!scopeDefault || !globalDefault || sameModel(scopeDefault, globalDefault)) return null;
  return shown && sameModel(shown, scopeDefault) ? globalDefault : scopeDefault;
}

type TapKeyEvent = Pick<
  KeyboardEvent,
  "code" | "repeat" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey"
>;

/** Two quick, clean presses of one modifier key: no other key or click between them. */
export function createModifierDoubleTap(code: "MetaLeft" | "ControlLeft") {
  let pressedAt: number | null = null;
  let releasedAt: number | null = null;
  const otherModifierHeld = (event: TapKeyEvent) =>
    event.altKey || event.shiftKey || (code === "MetaLeft" ? event.ctrlKey : event.metaKey);
  const reset = () => {
    pressedAt = null;
    releasedAt = null;
  };
  return {
    reset,
    keydown(event: TapKeyEvent, now: number) {
      if (event.code !== code || otherModifierHeld(event)) return reset();
      if (event.repeat) return;
      if (releasedAt !== null && now - releasedAt > TAP_MAX_MS) releasedAt = null;
      pressedAt = now;
    },
    /** True when this release completes a double tap. */
    keyup(event: TapKeyEvent, now: number): boolean {
      if (event.code !== code) return false;
      if (pressedAt === null || now - pressedAt > TAP_MAX_MS) {
        reset();
        return false;
      }
      pressedAt = null;
      if (releasedAt === null) {
        releasedAt = now;
        return false;
      }
      releasedAt = null;
      return true;
    },
  };
}
