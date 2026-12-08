import { describe, expect, it } from "vite-plus/test";

import { gateKeystroke, type KeystrokeMark } from "./composerShaderFx";

const played: KeystrokeMark = { kind: "type", fromLeft: 100, seenAt: 1000 };

describe("gateKeystroke", () => {
  it.each([
    {
      name: "plays the first keystroke",
      last: null,
      kind: "type" as const,
      fromLeft: 100,
      at: 1000,
      expected: { play: true, mark: played },
    },
    {
      name: "skips a keystroke a few px on within a burst, keeping the played position",
      last: played,
      kind: "type" as const,
      fromLeft: 108,
      at: 1080,
      expected: { play: false, mark: { kind: "type", fromLeft: 100, seenAt: 1080 } },
    },
    {
      name: "plays once the caret has moved far enough from the last played keystroke",
      last: { kind: "type", fromLeft: 100, seenAt: 1400 } as const,
      kind: "type" as const,
      fromLeft: 160,
      at: 1480,
      expected: { play: true, mark: { kind: "type", fromLeft: 160, seenAt: 1480 } },
    },
    {
      name: "plays in place after a pause",
      last: played,
      kind: "type" as const,
      fromLeft: 104,
      at: 1700,
      expected: { play: true, mark: { kind: "type", fromLeft: 104, seenAt: 1700 } },
    },
    {
      name: "plays a delete right after typing in the same spot",
      last: played,
      kind: "erase" as const,
      fromLeft: 96,
      at: 1100,
      expected: { play: true, mark: { kind: "erase", fromLeft: 96, seenAt: 1100 } },
    },
    {
      name: "always plays the first input and counts it as typing",
      last: played,
      kind: "input" as const,
      fromLeft: 102,
      at: 1050,
      expected: { play: true, mark: { kind: "type", fromLeft: 102, seenAt: 1050 } },
    },
  ])("$name", ({ last, kind, fromLeft, at, expected }) => {
    expect(gateKeystroke(last, kind, fromLeft, at)).toEqual(expected);
  });
});
