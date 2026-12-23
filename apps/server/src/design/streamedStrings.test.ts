import { expect, it } from "vite-plus/test";

import { StreamedStrings } from "./streamedStrings.ts";

const INPUT = {
  options: { deep: ["not me", { content: "nor me" }] },
  replace_all: true,
  count: 12,
  file_path: "/work/a.html",
  content: '<p class="x">中文 😀 \\ tab\t line\n</p>',
};

it("reads the same values wherever the text was cut", () => {
  const plain = JSON.stringify(INPUT, null, 1);
  const escaped = plain.replace(/[^\0-~]/g, (char) =>
    [...Array(char.length).keys()]
      .map((at) => `\\u${char.charCodeAt(at).toString(16).padStart(4, "0")}`)
      .join(""),
  );
  for (const json of [plain, escaped]) {
    for (const size of [1, 2, 3, 7, 50, json.length]) {
      const strings = new StreamedStrings();
      for (let at = 0; at < json.length; at += size) strings.push(json.slice(at, at + size));
      expect(strings.whole("file_path")).toBe(INPUT.file_path);
      expect(strings.whole("content")).toBe(INPUT.content);
      expect(strings.whole("replace_all")).toBe("true");
      expect(strings.whole("count")).toBe("12");
      expect(strings.whole("deep")).toBeUndefined();
    }
  }
});

it("shows a string before it ends, without the start of an escape", () => {
  const strings = new StreamedStrings();
  strings.push('{"content":"<h1>Hi</h1>\\');
  expect(strings.text("content")).toBe("<h1>Hi</h1>");
  expect(strings.whole("content")).toBeUndefined();
  strings.push('n"');
  expect(strings.whole("content")).toBe("<h1>Hi</h1>\n");
});
