const DOUBLE_PRESS_MS = 500;

/**
 * Pairs two quick Escape presses that nothing else used. Any other key, or an Escape that a
 * menu, dialog, or editor took (claimed at press time, prevented, or never reaching the
 * window's bubble phase), breaks the pair.
 */
export function createDoubleEscape() {
  let firstAt: number | null = null;
  let pressed: "free" | "used" | null = null;
  const reset = () => {
    firstAt = null;
    pressed = null;
  };
  return {
    reset,
    /** Window capture phase, every keydown. `free` says nothing owns this Escape at press time. */
    capture(key: string, free: boolean) {
      if (pressed !== null) firstAt = null;
      if (key !== "Escape") return reset();
      pressed = free ? "free" : "used";
    },
    /** Window bubble phase, on Escape. True when this press completes a double press. */
    bubble(used: boolean, now: number): boolean {
      const free = pressed === "free" && !used;
      pressed = null;
      if (!free) {
        firstAt = null;
        return false;
      }
      if (firstAt !== null && now - firstAt <= DOUBLE_PRESS_MS) {
        firstAt = null;
        return true;
      }
      firstAt = now;
      return false;
    },
  };
}
