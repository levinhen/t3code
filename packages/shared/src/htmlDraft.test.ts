import { describe, expect, it } from "vite-plus/test";

import { htmlDraftPage } from "./htmlDraft.ts";

/** Every page shown while the new text arrives a character at a time. */
const shownWhile = (page: string, replaced: string, text: string) => {
  const at = page.indexOf(replaced);
  const edit = { before: page.slice(0, at), replaced, after: page.slice(at + replaced.length) };
  return [...Array(text.length + 1).keys()].map(
    (length) => htmlDraftPage({ edit, text: text.slice(0, length), done: false }) ?? page,
  );
};

const depthBefore = (html: string, mark: string) => {
  const head = html.slice(0, html.indexOf(mark));
  return (head.match(/<(?!img)\w/g) ?? []).length - (head.match(/<\//g) ?? []).length;
};

const PAGE = `<main>
  <section class="hero">
    <h1>Old title</h1>
    <p>Old text</p>
  </section>
  <footer>End</footer>
</main>`;

describe("a new page", () => {
  it("shows nothing until there is something to see, then never half a tag", () => {
    const page = (text: string, done = false) => htmlDraftPage({ edit: null, text, done });
    expect(page("<style>h1 { color: red }")).toBeNull();
    expect(page('<style></style></head><body><h1 class="a')).toBe("<style></style></head><body>");
    expect(page("<body><h1>Hi</h1")).toBe("<body><h1>Hi");
    expect(page("plain", true)).toBe("plain");
  });
});

describe("an edit", () => {
  it.each([
    [
      "adds a block before",
      `<h1>Old title</h1>`,
      `<div class="tag">\n  New\n</div>\n<h1>Old title</h1>`,
    ],
    [
      "rewrites a whole section",
      `  <section class="hero">\n    <h1>Old title</h1>\n    <p>Old text</p>\n  </section>`,
      `  <section class="hero">\n    <h1>New title</h1>\n    <img src="a.png">\n    <p>New <b>text</b></p>\n  </section>\n  <section>\n    <p>More</p>\n  </section>`,
    ],
    ["changes one line", `<p>Old text</p>`, `<p>Some <em>new</em> text</p>`],
    [
      "ends inside another element",
      `<h1>Old title</h1>\n    <p>`,
      `<h1>New</h1>\n    <div>x</div>\n    <p>`,
    ],
  ])("keeps what follows where it was: %s", (_name, replaced, text) => {
    for (const html of shownWhile(PAGE, replaced, text)) {
      expect(depthBefore(html, "<footer>")).toBe(1);
      expect(html.match(/<footer>/g)).toHaveLength(1);
    }
  });

  it("grows in front of the old text and drops each old line it reaches", () => {
    const replaced = "    <h1>Old title</h1>\n    <p>Old text</p>";
    const text = "    <h1>New</h1>\n    <p>Old text</p>\n    <p>More</p>";
    const shown = shownWhile(PAGE, replaced, text);
    const middle = (length: number) =>
      shown[length]!.slice(PAGE.indexOf(replaced)).split("\n  </section>")[0];
    expect(middle("    <h1>Ne".length)).toBe(`    <h1>Ne</h1>${replaced}`);
    expect(middle("    <h1>New</h1>\n    <p>Old text</p>\n".length)).toBe(
      "    <h1>New</h1>\n    <p>Old text</p>\n",
    );
  });

  it("applies styles rule by rule and leaves scripts for the reload", () => {
    const page = "<style>.a { color: red; }\n.b { margin: 0; }</style><script>run(1)</script>";
    const shown = shownWhile(page, ".a { color: red; }", ".a { color: blue; padding: 1px; }");
    expect(new Set(shown)).toEqual(
      new Set([
        page.replace("}\n.b", "}\n\n.b"),
        page.replace("}\n.b", "}\n.a { color: blue; padding: 1px; }\n.b"),
      ]),
    );
    expect(new Set(shownWhile(page, "run(1)", "run(2)"))).toEqual(new Set([page]));
  });
});
