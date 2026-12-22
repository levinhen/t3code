/**
 * A design file's adjustable values: CSS variables in a `<style>` block, each marked by a comment on
 * its line: `[min..max step n]` for a slider, `[a | b]` for choices, no brackets for a color, as in
 * `--radius: 12px; /* tweak: Corner radius [0..24] *\/`. Values live only in the file.
 */
export type HtmlTweakControl =
  | {
      readonly type: "range";
      readonly min: number;
      readonly max: number;
      readonly step: number;
      readonly unit: string;
    }
  | { readonly type: "options"; readonly options: ReadonlyArray<string> }
  | { readonly type: "color" };

export interface HtmlTweak {
  /** The CSS variable, with its leading dashes. */
  readonly name: string;
  readonly label: string;
  readonly value: string;
  readonly control: HtmlTweakControl;
}

export type HtmlTweakValues = Readonly<Record<string, string>>;

/** Sets variables on the open page without reloading it (see htmlRender/filePreviewTweaks.js). */
export const HTML_TWEAKS_METHOD = "t3/file-preview/tweaks";

export const htmlTweaksMessage = (values: HtmlTweakValues) => ({
  jsonrpc: "2.0" as const,
  method: HTML_TWEAKS_METHOD,
  params: { values },
});

const STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
const DECLARATION =
  /(--[\w-]+)([ \t]*:[ \t]*)([^;{}\r\n]*?)[ \t]*;?[ \t]*\/\*\s*tweak\s*[:：]\s*([^[\]*]+?)\s*(?:\[([^\]*]*)\]\s*)?\*\//gi;
const NUMBER = String.raw`-?\d*\.?\d+`;
const RANGE = new RegExp(
  String.raw`^\s*(${NUMBER})[a-z%]*\s*\.\.\s*(${NUMBER})[a-z%]*\s*(?:step\s+(${NUMBER})[a-z%]*\s*)?$`,
  "i",
);
const NUMERIC_VALUE = new RegExp(`^(${NUMBER})([a-z%]*)$`, "i");

function readControl(value: string, spec: string | undefined): HtmlTweakControl | null {
  if (spec === undefined) return { type: "color" };
  const range = RANGE.exec(spec);
  if (range === null) {
    const options = spec.split("|").map((option) => option.trim());
    return options.length > 1 && options.every((option) => /^[^;{}]+$/.test(option))
      ? { type: "options", options }
      : null;
  }
  const numeric = NUMERIC_VALUE.exec(value);
  const min = Number(range[1]);
  const max = Number(range[2]);
  const step = Number(range[3] ?? (Number.isInteger(min) && max - min >= 5 ? 1 : 0.01));
  return numeric !== null && min < max && step > 0
    ? { type: "range", min, max, step, unit: numeric[2] ?? "" }
    : null;
}

interface LocatedTweak {
  readonly tweak: HtmlTweak;
  readonly start: number;
}

function locateTweaks(html: string): ReadonlyArray<LocatedTweak> {
  const located = new Map<string, LocatedTweak>();
  for (const block of html.matchAll(STYLE_BLOCK)) {
    const css = block[1] ?? "";
    const cssStart = block.index + block[0].indexOf(">") + 1;
    for (const match of css.matchAll(DECLARATION)) {
      const [, name = "", separator = "", value = "", label = "", spec] = match;
      const control = value === "" ? null : readControl(value, spec);
      if (control === null || located.has(name)) continue;
      located.set(name, {
        tweak: { name, label, value, control },
        start: cssStart + match.index + name.length + separator.length,
      });
    }
  }
  return [...located.values()];
}

/** The file's tweaks in source order; the first declaration of a variable wins. */
export const readHtmlTweaks = (html: string): ReadonlyArray<HtmlTweak> =>
  locateTweaks(html).map(({ tweak }) => tweak);

/** Replaces the values of the named tweaks and leaves every other byte as it was. */
export function setHtmlTweakValues(html: string, values: HtmlTweakValues): string {
  let result = "";
  let copied = 0;
  for (const { tweak, start } of locateTweaks(html)) {
    result += html.slice(copied, start) + (values[tweak.name] ?? tweak.value);
    copied = start + tweak.value.length;
  }
  return result + html.slice(copied);
}
