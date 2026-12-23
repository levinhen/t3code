const TAP_MAX_MS = 300;

type TapKeyEvent = Pick<
  KeyboardEvent,
  "key" | "repeat" | "isComposing" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey"
>;

const isChordKey = (key: string) => key === "Meta" || key === "Shift";

/**
 * Command and Shift pressed together and let go quickly, in either order, with no other key.
 * The time limit also keeps out system chords such as Cmd+Shift+4, whose last key macOS never
 * passes on.
 */
export function createCommandShiftTap() {
  let state: "idle" | "first" | "both" = "idle";
  let bothAt = 0;
  const reset = () => {
    state = "idle";
  };
  return {
    reset,
    keydown(event: TapKeyEvent, now: number) {
      if (!isChordKey(event.key) || event.isComposing || event.altKey || event.ctrlKey) {
        return reset();
      }
      if (event.repeat) return;
      if (!(event.metaKey && event.shiftKey)) {
        state = "first";
        return;
      }
      if (state !== "first") return reset();
      state = "both";
      bothAt = now;
    },
    /** True when this release completes the tap. */
    keyup(event: TapKeyEvent, now: number): boolean {
      if (!isChordKey(event.key)) return false;
      if (state === "both" && (event.metaKey || event.shiftKey)) return false;
      const tapped = state === "both" && now - bothAt <= TAP_MAX_MS;
      reset();
      return tapped;
    },
  };
}
