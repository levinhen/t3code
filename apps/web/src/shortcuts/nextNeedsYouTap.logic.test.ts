import { describe, expect, it } from "vite-plus/test";

import { createCommandShiftTap } from "./nextNeedsYouTap.logic";

type Step = readonly [
  type: "down" | "up",
  key: string,
  held: string,
  at: number,
  isComposing?: boolean,
];

/** Plays the keys, with the modifiers each event reports held ("ms" = Meta and Shift). */
function play(steps: ReadonlyArray<Step>): number {
  const tap = createCommandShiftTap();
  let taps = 0;
  for (const [type, key, held, at, isComposing = false] of steps) {
    const event = {
      key,
      repeat: false,
      isComposing,
      metaKey: held.includes("m"),
      shiftKey: held.includes("s"),
      altKey: held.includes("a"),
      ctrlKey: held.includes("c"),
    };
    if (type === "down") tap.keydown(event, at);
    else if (tap.keyup(event, at)) taps += 1;
  }
  return taps;
}

const TAP: ReadonlyArray<Step> = [
  ["down", "Meta", "m", 0],
  ["down", "Shift", "ms", 20],
  ["up", "Shift", "m", 100],
  ["up", "Meta", "", 120],
];

describe("createCommandShiftTap", () => {
  it("fires once per tap, in either order", () => {
    expect(play(TAP)).toBe(1);
    expect(play([...TAP, ...TAP])).toBe(2);
    expect(
      play([
        ["down", "Shift", "s", 0],
        ["down", "Meta", "ms", 20],
        ["up", "Shift", "m", 100],
        ["up", "Meta", "", 120],
      ]),
    ).toBe(1);
  });

  it("ignores a chord with another key, pressed before or after the second modifier", () => {
    expect(
      play([
        ["down", "Meta", "m", 0],
        ["down", "Shift", "ms", 20],
        ["down", "u", "ms", 60],
        ["up", "Shift", "m", 100],
        ["up", "Meta", "", 120],
      ]),
    ).toBe(0);
    expect(
      play([
        ["down", "Meta", "m", 0],
        ["down", "c", "m", 20],
        ["down", "Shift", "ms", 60],
        ["up", "Shift", "m", 100],
        ["up", "Meta", "", 120],
      ]),
    ).toBe(0);
  });

  it("ignores a third modifier, one modifier alone and an input method's keys", () => {
    expect(
      play([
        ["down", "Alt", "a", 0],
        ["down", "Meta", "am", 10],
        ["down", "Shift", "ams", 20],
        ["up", "Alt", "ms", 60],
        ["up", "Shift", "m", 100],
        ["up", "Meta", "", 120],
      ]),
    ).toBe(0);
    expect(
      play([
        ["down", "Shift", "s", 0],
        ["up", "Shift", "", 50],
      ]),
    ).toBe(0);
    expect(
      play([
        ["down", "Meta", "m", 0, true],
        ["down", "Shift", "ms", 20, true],
        ["up", "Shift", "m", 100],
        ["up", "Meta", "", 120],
      ]),
    ).toBe(0);
  });

  it("ignores keys held longer than a tap, as in a system screenshot", () => {
    expect(
      play([
        ["down", "Meta", "m", 0],
        ["down", "Shift", "ms", 20],
        ["up", "Shift", "m", 380],
        ["up", "Meta", "", 400],
      ]),
    ).toBe(0);
  });
});
