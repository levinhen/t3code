import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Design, DesignScreen, DesignStep } from "@t3tools/contracts/designs";
import { describe, expect, it } from "vite-plus/test";

import { designBoardLayout, newestOf, screenArrivals } from "./designBoardLayout";
import type { Rect } from "./designCanvasLayout";

const phone: DesignStep = { _tag: "Edit", change: "phone", words: "" };
const round: DesignStep = { _tag: "Round", round: 1, from: "brief", letters: [], words: "" };
const pick: DesignStep = { _tag: "Pick", round: 1, letter: "B" };

/** One screen per entry: its steps, or null while no sub makes it. */
const layoutOf = (...made: ReadonlyArray<ReadonlyArray<DesignStep> | null>) =>
  designBoardLayout(
    made.map((steps, index): DesignScreen => ({
      name: `Screen ${index}`,
      purpose: "",
      folder: `design/shop/${index}`,
      threadId: steps === null ? null : ThreadId.make(`sub-${index}`),
    })),
    made.map((steps, index) =>
      steps === null
        ? null
        : ({
            threadId: ThreadId.make(`sub-${index}`),
            folder: `design/shop/${index}`,
            steps,
          } as unknown as Design),
    ),
  );

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

describe("designBoardLayout", () => {
  it("keeps every frame clear of the others, whatever a screen has", () => {
    const { places } = layoutOf([round, pick, phone], [], [phone], null, [round], []);
    const frames = places.flatMap(({ page, phone, rounds }) => [
      page,
      ...(phone === null ? [] : [phone]),
      ...rounds.flatMap((row) => row.frames),
    ]);
    expect(frames).toHaveLength(6 + 2 + 6);
    for (const [index, frame] of frames.entries())
      expect(frames.slice(index + 1).filter((other) => overlaps(frame, other))).toEqual([]);
  });

  it("leaves a screen where it is when its round or another's sub starts", () => {
    const spots = (layout: ReturnType<typeof layoutOf>) =>
      layout.places.map(({ page }) => [page.x, page.y]);
    expect(spots(layoutOf([round, pick], [], null, null))).toEqual(
      spots(layoutOf([], null, null, null)),
    );
  });

  it("puts the old drafts of every screen under one line below all rounds", () => {
    const aside: DesignStep = {
      _tag: "SetAside",
      variants: [
        { round: 1, letter: "A" },
        { round: 1, letter: "C" },
      ],
      aside: true,
    };
    const { places, old } = layoutOf([round, aside], [round], [round, aside]);
    expect(places.map((place) => place.rounds.map(({ frames }) => frames.length))).toEqual([
      [1],
      [3],
      [1],
    ]);
    const bottom = Math.max(...places.flatMap(({ rounds }) => rounds.map((row) => row.y)));
    expect(old!.y).toBeGreaterThan(bottom);
    expect(old!.rows).toHaveLength(2);
    expect(old!.rows[1]!.y).toBeGreaterThan(old!.rows[0]!.y);
    expect(layoutOf([round]).old).toBeNull();
  });

  it("counts only pages in what shows the whole set", () => {
    expect(layoutOf([round], []).pages).toEqual(layoutOf([], []).pages);
  });
});

describe("newestOf", () => {
  const first = (...steps: DesignStep[]) => layoutOf(steps, []).places[0]!;

  it("is the round while one is open, and the page once a variant became it", () => {
    expect(newestOf(first(round))).toEqual(first(round).rounds[0]);
    expect(newestOf(first(round, pick))).toEqual(first(round, pick).page);
    expect(newestOf(first(round, pick, phone)).width).toBeGreaterThan(first().page.width);
  });

  it("counts what the user can look at, not every small edit", () => {
    const words: DesignStep = { _tag: "Edit", change: "words", words: "wider" };
    expect(screenArrivals(layoutOf(null).places[0]!)).toBe(0);
    expect(screenArrivals(first(round, pick, words))).toBe(screenArrivals(first(round, pick)));
    expect(screenArrivals(first(round, pick, phone))).toBe(screenArrivals(first(round, pick)) + 1);
  });
});
