import { describe, expect, it } from "vite-plus/test";

import { gateKeystroke, type KeystrokeMark } from "./composerShaderFx";

const played: KeystrokeMark = { kind: "type", playedAt: 1000 };

describe("gateKeystroke", () => {
  it.each([
    {
      name: "plays the first keystroke",
      last: null,
      kind: "type" as const,
      at: 1000,
      expected: { play: true, mark: played },
    },
    {
      name: "skips a keystroke within 0.3 s of the last one played",
      last: played,
      kind: "type" as const,
      at: 1250,
      expected: { play: false, mark: played },
    },
    {
      name: "plays 0.3 s after the last one played, so steady typing still shows",
      last: played,
      kind: "type" as const,
      at: 1300,
      expected: { play: true, mark: { kind: "type", playedAt: 1300 } },
    },
    {
      name: "plays a delete right after typing",
      last: played,
      kind: "erase" as const,
      at: 1050,
      expected: { play: true, mark: { kind: "erase", playedAt: 1050 } },
    },
    {
      name: "always plays the first input and counts it as typing",
      last: played,
      kind: "input" as const,
      at: 1050,
      expected: { play: true, mark: { kind: "type", playedAt: 1050 } },
    },
  ])("$name", ({ last, kind, at, expected }) => {
    expect(gateKeystroke(last, kind, at)).toEqual(expected);
  });
});
