import { describe, expect, it } from "vite-plus/test";

import { groupColor, groupTitle, nextWindowNumber } from "./windows.ts";

describe("nextWindowNumber", () => {
  it("takes the smallest number no open window uses", () => {
    expect(nextWindowNumber([])).toBe(1);
    expect(nextWindowNumber([1, 2, 4])).toBe(3);
    expect(nextWindowNumber([2, 3])).toBe(1);
  });

  it("wraps once all nine are open", () => {
    const all = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    expect(nextWindowNumber(all)).toBe(1);
    expect(nextWindowNumber([...all, 1])).toBe(2);
  });
});

describe("group labels", () => {
  it("puts the number before the name and keeps one color per number", () => {
    expect(groupTitle(3, "  Checkout flow ")).toBe("3 · Checkout flow");
    expect(groupTitle(4, " ")).toBe("4");
    expect(groupColor(1)).toBe(groupColor(1));
    expect(new Set([1, 2, 3, 4, 5, 6, 7, 8, 9].map(groupColor)).size).toBe(9);
  });
});
