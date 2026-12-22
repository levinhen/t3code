import { describe, expect, it } from "@effect/vitest";

import { prepareMarkdown } from "./machineTranslationMarkdown.ts";

const REPLY = [
  "## Summary",
  "",
  "I fixed **the bug** in `parseLocale` & checked <https://example.com/a>.",
  "",
  "- [ ] Run `vp test` first",
  "  1. See [TurnTranslation.ts:42](/abs/TurnTranslation.ts:42)",
  "    ```ts",
  "    const answer = 42; // do not translate",
  "    ```",
  "> Note: a < b",
  "",
  "| File | Change |",
  "| --- | :-: |",
  "| `a|b.ts` | Added a test |",
  "",
  "---",
  "Done: https://example.com/x.",
].join("\n");

describe("prepareMarkdown", () => {
  it("sends only prose, with code, links, and URLs held back", () => {
    const { units } = prepareMarkdown(REPLY, "html");
    expect(units).toEqual([
      "Summary",
      'I fixed <b>the bug</b> in <span translate="no" class="notranslate">{{0}}</span> &amp; checked <span translate="no" class="notranslate">{{1}}</span>.',
      'Run <span translate="no" class="notranslate">{{0}}</span> first',
      'See <span translate="no" class="notranslate">{{0}}</span>',
      "Note: a &lt; b",
      "File",
      "Change",
      "Added a test",
      'Done: <span translate="no" class="notranslate">{{0}}</span>.',
    ]);
    expect(prepareMarkdown(REPLY, "plain").units[1]).toBe(
      "I fixed **the bug** in {{0}} & checked {{1}}.",
    );
  });

  it("rebuilds the same Markdown from untranslated units", () => {
    for (const mode of ["html", "plain"] as const) {
      const prepared = prepareMarkdown(REPLY, mode);
      const restored = prepared.units.map((unit, index) => prepared.restore(index, unit));
      expect(prepared.rebuild(restored)).toBe(REPLY);
      expect(prepared.rebuild([])).toBe(REPLY);
    }
  });

  it("puts code back where the translation moved it", () => {
    const prepared = prepareMarkdown("Set `x` to **3** before `run()`.", "html");
    const restored = prepared.restore(
      0,
      ' 在 <span translate="no" class="notranslate">{{1}}</span> 之前把<span translate="no">{{0}}</span>设为<b>3</b>&#39;。 ',
    );
    expect(prepared.rebuild([restored])).toBe("在 `run()` 之前把`x`设为**3**'。");
  });

  it("reads placeholders a plain service spaced out or widened", () => {
    const prepared = prepareMarkdown("Open `a.ts` and `b.ts`.", "plain");
    expect(prepared.restore(0, "打开 { {0} } 和 ｛｛1｝｝。")).toBe("打开 `a.ts` 和 `b.ts`。");
  });

  it("keeps a line as written when its translation drops or repeats a placeholder", () => {
    const prepared = prepareMarkdown("- Open `a.ts` and `b.ts`.\n- Done.", "plain");
    expect(prepared.restore(0, "打开 {{0}}。")).toBeUndefined();
    expect(prepared.restore(0, "打开 {{0}} {{0}} {{1}}。")).toBeUndefined();
    expect(prepared.rebuild([undefined, "完成。"])).toBe("- Open `a.ts` and `b.ts`.\n- 完成。");
  });
});
