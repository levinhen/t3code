import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { createModifierDoubleTap, resolveDefaultModelSwapTarget } from "./defaultModelSwap.logic";

const opus = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-5" };
const neon = { instanceId: ProviderInstanceId.make("antigravity"), model: "gemini-4-neon" };
const sol = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2-sol" };

describe("resolveDefaultModelSwapTarget", () => {
  it("swaps between the scope default and the global default", () => {
    const defaults = { scopeDefault: opus, globalDefault: neon };
    expect(resolveDefaultModelSwapTarget({ ...defaults, shown: opus })).toEqual(neon);
    expect(resolveDefaultModelSwapTarget({ ...defaults, shown: neon })).toEqual(opus);
  });

  it("returns to the scope default from any other model", () => {
    expect(
      resolveDefaultModelSwapTarget({ shown: sol, scopeDefault: opus, globalDefault: neon }),
    ).toEqual(opus);
  });

  it("has nothing to swap when the scope uses the global default", () => {
    expect(
      resolveDefaultModelSwapTarget({ shown: sol, scopeDefault: neon, globalDefault: neon }),
    ).toBeNull();
    expect(
      resolveDefaultModelSwapTarget({ shown: sol, scopeDefault: opus, globalDefault: null }),
    ).toBeNull();
  });
});

const key = (code: string, modifiers: { shiftKey?: boolean; repeat?: boolean } = {}) => ({
  code,
  repeat: modifiers.repeat ?? false,
  altKey: false,
  ctrlKey: false,
  metaKey: code.startsWith("Meta") || code === "KeyC",
  shiftKey: modifiers.shiftKey ?? false,
});

function tap(detector: ReturnType<typeof createModifierDoubleTap>, at: number, holdMs = 60) {
  detector.keydown(key("MetaLeft"), at);
  return detector.keyup(key("MetaLeft"), at + holdMs);
}

describe("createModifierDoubleTap", () => {
  it("fires on the release of a second quick tap", () => {
    const detector = createModifierDoubleTap("MetaLeft");
    expect(tap(detector, 0)).toBe(false);
    expect(tap(detector, 200)).toBe(true);
    expect(tap(detector, 400)).toBe(false);
    expect(tap(detector, 600)).toBe(true);
  });

  it("ignores taps that are held or spaced too long", () => {
    const held = createModifierDoubleTap("MetaLeft");
    expect(tap(held, 0, 500)).toBe(false);
    expect(tap(held, 600)).toBe(false);

    const spaced = createModifierDoubleTap("MetaLeft");
    expect(tap(spaced, 0)).toBe(false);
    expect(tap(spaced, 1000)).toBe(false);
  });

  it("ignores a Command chord between taps", () => {
    const detector = createModifierDoubleTap("MetaLeft");
    expect(tap(detector, 0)).toBe(false);
    detector.keydown(key("MetaLeft"), 100);
    detector.keydown(key("KeyC"), 120);
    expect(detector.keyup(key("MetaLeft"), 150)).toBe(false);
    expect(tap(detector, 200)).toBe(false);
  });

  it("ignores the right Command key and Shift+Command", () => {
    const right = createModifierDoubleTap("MetaLeft");
    expect(tap(right, 0)).toBe(false);
    right.keydown(key("MetaRight"), 100);
    right.keyup(key("MetaRight"), 150);
    expect(tap(right, 200)).toBe(false);

    const shifted = createModifierDoubleTap("MetaLeft");
    expect(tap(shifted, 0)).toBe(false);
    shifted.keydown(key("MetaLeft", { shiftKey: true }), 100);
    expect(shifted.keyup(key("MetaLeft"), 150)).toBe(false);
  });
});
