import { describe, expect, it } from "@effect/vitest";

import { isWrittenIn, userInputTranslationTexts } from "./turnTranslation.ts";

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

describe("userInputTranslationTexts", () => {
  it("lists each text a question card shows once, trimmed, without blanks", () => {
    expect(
      userInputTranslationTexts([
        {
          header: "Database",
          question: " Which database? ",
          options: [
            { label: "SQLite", description: "Embedded" },
            { label: "Postgres", description: "" },
          ],
        },
        { header: "Database", question: "Keep the cache?", options: [{ label: "SQLite" }] },
      ]),
    ).toEqual(["Database", "Which database?", "SQLite", "Embedded", "Postgres", "Keep the cache?"]);
  });
});
