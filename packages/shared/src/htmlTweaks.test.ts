import { describe, expect, it } from "vite-plus/test";

import { readHtmlTweaks, setHtmlTweakValues } from "./htmlTweaks.ts";

const page = `<!doctype html>
<style media="screen">
  :root {
    --accent: oklch(0.6 0.1 180); /* tweak: Accent */
    --ink: #111; /* the text color */
    --density: 1; /* tweak: 密度 [0.8..1.4 step 0.05] */
    --radius: 12px; /* tweak: Corner radius [0px..24px] */
    --layout: row; /* tweak: Card layout [row | column] */
    --gap: calc(1px * 2); /* tweak: Gap [0..10] */
    --shadow: none
    /* tweak: Not on the same line */
  }
  @media (prefers-color-scheme: dark) { :root { --accent: teal; /* tweak: Accent, dark */ } }
</style>
<pre>--sample: 1; /* tweak: Outside a style block [0..2] */</pre>`;

describe("HTML tweaks", () => {
  it("reads the annotated variables of style blocks", () => {
    expect(readHtmlTweaks(page)).toEqual([
      {
        name: "--accent",
        label: "Accent",
        value: "oklch(0.6 0.1 180)",
        control: { type: "color" },
      },
      {
        name: "--density",
        label: "密度",
        value: "1",
        control: { type: "range", min: 0.8, max: 1.4, step: 0.05, unit: "" },
      },
      {
        name: "--radius",
        label: "Corner radius",
        value: "12px",
        control: { type: "range", min: 0, max: 24, step: 1, unit: "px" },
      },
      {
        name: "--layout",
        label: "Card layout",
        value: "row",
        control: { type: "options", options: ["row", "column"] },
      },
    ]);
  });

  it("rewrites only the values it is given", () => {
    const next = setHtmlTweakValues(page, {
      "--radius": "4px",
      "--accent": "#ff0000",
      "--unknown": "1",
    });
    expect(next).toBe(
      page.replace("oklch(0.6 0.1 180)", "#ff0000").replace("--radius: 12px", "--radius: 4px"),
    );
  });
});
