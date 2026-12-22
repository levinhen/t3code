import { describe, expect, it } from "@effect/vitest";

import { userInputTranslationTexts } from "./turnTranslation.ts";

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
