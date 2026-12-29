import type { DesignStep } from "@t3tools/contracts/designs";
import { describe, expect, it } from "vite-plus/test";

import {
  boundsOf,
  designCanvasLayout,
  readVariantName,
  variantsIn,
  viewOf,
} from "./designCanvasLayout";

const round = (
  number: number,
  from: "brief" | "near" | "mix" | "page",
  ...sources: ReadonlyArray<string>
): DesignStep => ({
  _tag: "Round",
  round: number,
  from,
  letters: [],
  sources: sources.map((name) => readVariantName(name)!),
  words: "",
});
const pick = (name: string): DesignStep => ({ _tag: "Pick", ...readVariantName(name)! });
const phone: DesignStep = { _tag: "Edit", change: "phone", words: "" };
const setAside = (...variants: ReadonlyArray<string>): DesignStep => ({
  _tag: "SetAside",
  variants: variants.map((name) => readVariantName(name)!),
  aside: true,
});

const layout = (...steps: DesignStep[]) => designCanvasLayout({ folder: "design/pricing", steps });
const names = (...steps: DesignStep[]) =>
  layout(...steps).rows.map(({ frames }) => frames.map(({ id }) => id).join(" "));

describe("designCanvasLayout", () => {
  it("puts the page after the rounds it was made from, and later rounds below it", () => {
    expect(names()).toEqual([]);
    expect(names(round(1, "brief"), pick("1B"), phone, round(2, "page"))).toEqual([
      "1A 1B 1C",
      "page phone",
      "2A 2B 2C",
    ]);
    expect(names(round(1, "brief"), pick("1B"), phone, round(2, "page"), pick("2A"))).toEqual([
      "1A 1B 1C",
      "2A 2B 2C",
      "page",
    ]);
  });

  it("draws a line only from the row right above", () => {
    const { rows, lines } = layout(
      round(1, "brief"),
      round(2, "near", "1B"),
      round(3, "mix", "1A", "2C"),
    );
    const center = (id: string) => {
      const frame = rows.flatMap(({ frames }) => frames).find((one) => one.id === id)!;
      return frame.x + frame.width / 2;
    };
    expect(lines.map(({ x }) => x)).toEqual([center("1B"), center("2C")]);
    for (const [index, { from, to }] of lines.entries()) {
      expect(from).toBe(rows[index]!.y + rows[index]!.height);
      expect(to).toBe(rows[index + 1]!.y);
    }
  });

  it("puts the page straight under the variant it came from", () => {
    const { rows, lines } = layout(round(1, "brief"), pick("1C"), phone);
    const [page, phoneFrame] = rows[1]!.frames;
    expect(lines.map(({ x }) => x)).toEqual([page!.x + page!.width / 2]);
    expect(page!.x).toBe(rows[0]!.frames[2]!.x);
    expect(phoneFrame!.x).toBeGreaterThan(page!.x + page!.width);
  });

  it("names each frame's file", () => {
    const { rows } = layout(round(1, "brief"), pick("1B"));
    expect(rows.flatMap(({ frames }) => frames.map(({ path }) => path))).toEqual([
      "design/pricing/round-1.a.html",
      "design/pricing/round-1.b.html",
      "design/pricing/round-1.c.html",
      "design/pricing/design.html",
    ]);
  });

  it("moves what is set aside below everything else, and closes the gap a whole round leaves", () => {
    const { rows, old } = layout(
      round(1, "brief"),
      round(2, "near", "1B"),
      setAside("1A", "1B", "1C", "2C"),
    );
    expect(rows.map(({ y, frames }) => [y, frames.map(({ id }) => id)])).toEqual([
      [0, ["2A", "2B"]],
    ]);
    expect(old!.rows.map(({ frames }) => frames.map(({ id, path }) => [id, path]))).toEqual([
      [
        ["1A", "design/pricing/old/round-1.a.html"],
        ["1B", "design/pricing/old/round-1.b.html"],
        ["1C", "design/pricing/old/round-1.c.html"],
      ],
      [["2C", "design/pricing/old/round-2.c.html"]],
    ]);
    expect(old!.y).toBeGreaterThan(rows[0]!.height);
    expect(old!.rows[0]!.y).toBeGreaterThan(old!.y);
    // A page keeps its letter's column, so it is found where it was.
    expect(old!.rows[1]!.x).toBe(old!.rows[0]!.frames[2]!.x);
  });

  it("selects with a box the drafts it touches, never the final page", () => {
    const { rows } = layout(round(1, "brief"), pick("1B"));
    const all = boundsOf(rows);
    expect(variantsIn(all, rows)).toEqual(["1A", "1B", "1C"]);
    const [first, second] = rows[0]!.frames;
    const corner = { x: first!.x + first!.width - 1, y: 10, width: second!.x + 2, height: 5 };
    expect(variantsIn({ ...corner, width: second!.x + 1 - corner.x }, rows)).toEqual(["1A", "1B"]);
    expect(variantsIn({ ...corner, y: -50 }, rows)).toEqual([]);
  });
});

it("shows all of what it is pointed at, no larger than asked", () => {
  const rect = boundsOf([
    { x: 100, y: -200, width: 1000, height: 300 },
    { x: 0, y: 100, width: 500, height: 900 },
  ]);
  expect(rect).toEqual({ x: 0, y: -200, width: 1100, height: 1200 });
  const screen = { width: 900, height: 700 };
  const { x, y, zoom } = viewOf(rect, screen);
  expect(rect.x * zoom + x).toBeGreaterThan(0);
  expect(rect.y * zoom + y).toBeGreaterThan(0);
  expect((rect.x + rect.width) * zoom + x).toBeLessThan(screen.width);
  expect((rect.y + rect.height) * zoom + y).toBeLessThan(screen.height);
  expect(viewOf({ x: 0, y: 0, width: 10, height: 10 }, screen, { max: 0.4 }).zoom).toBe(0.4);
});

it("starts at the top of what cannot shrink further", () => {
  const screen = { width: 900, height: 700 };
  const { y, zoom } = viewOf({ x: 0, y: -5000, width: 1000, height: 4000 }, screen, { min: 0.4 });
  expect(zoom).toBe(0.4);
  expect(-5000 * zoom + y).toBeGreaterThan(0);
  expect(-5000 * zoom + y).toBeLessThan(100);
});
