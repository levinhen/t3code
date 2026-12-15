import { describe, expect, it } from "vite-plus/test";

import { createDoubleEscape } from "./doubleEscapeStop.logic";

function press(
  presses: ReturnType<typeof createDoubleEscape>,
  now: number,
  options: { free?: boolean; used?: boolean } = {},
) {
  presses.capture("Escape", options.free ?? true);
  return presses.bubble(options.used ?? false, now);
}

describe("createDoubleEscape", () => {
  it("fires on the second quick free press, then starts over", () => {
    const presses = createDoubleEscape();
    expect(press(presses, 0)).toBe(false);
    expect(press(presses, 400)).toBe(true);
    expect(press(presses, 500)).toBe(false);
  });

  it("ignores presses too far apart", () => {
    const presses = createDoubleEscape();
    expect(press(presses, 0)).toBe(false);
    expect(press(presses, 600)).toBe(false);
    expect(press(presses, 900)).toBe(true);
  });

  it("does not count an Escape that closed a layer or that a handler used", () => {
    const presses = createDoubleEscape();
    expect(press(presses, 0, { free: false })).toBe(false);
    expect(press(presses, 100)).toBe(false);
    expect(press(presses, 200, { used: true })).toBe(false);
    expect(press(presses, 300)).toBe(false);
    expect(press(presses, 400)).toBe(true);
  });

  it("breaks the pair on another key", () => {
    const presses = createDoubleEscape();
    expect(press(presses, 0)).toBe(false);
    presses.capture("a", false);
    expect(press(presses, 200)).toBe(false);
  });

  it("breaks the pair when an Escape never reaches the bubble phase", () => {
    const presses = createDoubleEscape();
    expect(press(presses, 0)).toBe(false);
    presses.capture("Escape", true);
    expect(press(presses, 200)).toBe(false);
    expect(press(presses, 300)).toBe(true);
  });

  it("breaks the pair on reset", () => {
    const presses = createDoubleEscape();
    expect(press(presses, 0)).toBe(false);
    presses.reset();
    expect(press(presses, 200)).toBe(false);
  });
});
