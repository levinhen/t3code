import { describe, expect, it } from "@effect/vitest";

import { isWrittenIn } from "./turnTranslation.ts";

describe("isWrittenIn", () => {
  it("reads Chinese prose that names code and files as Chinese", () => {
    expect(
      isWrittenIn("我修改了 `apps/server/src/foo.ts` 里的 translate 函数，并补了测试。", "zh-CN"),
    ).toBe(true);
  });

  it("reads English prose quoting a Chinese label as English", () => {
    expect(
      isWrittenIn("Changed the button label to 翻译 in zh.json and reran the tests.", "zh"),
    ).toBe(false);
  });

  it("never claims a language without a script of its own", () => {
    expect(isWrittenIn("Done.", "en")).toBe(false);
  });
});
