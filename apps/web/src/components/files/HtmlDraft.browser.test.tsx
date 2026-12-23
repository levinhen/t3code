import {
  type HtmlDraft,
  htmlDraftBase,
  htmlDraftMessage,
  htmlDraftPage,
  type HtmlDraftUpdate,
} from "@t3tools/shared/htmlDraft";
import { FILE_PREVIEW_SCROLL_SCRIPT, readFilePreviewScroll } from "@t3tools/shared/htmlRender";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";

import { FileDocument } from "./BrowserDocumentFrame";
import { HtmlDraftContext } from "./htmlDraftContext";

const update = (id: string, draft: HtmlDraft, stays = true): HtmlDraftUpdate => ({
  id,
  base: htmlDraftBase(draft),
  html: htmlDraftPage(draft) ?? "",
  done: draft.done,
  stays,
});

/** The preview of a page, without the sandbox that would hide its contents from the test. */
async function openPage(html: string) {
  const frame = document.createElement("iframe");
  frame.srcdoc = html + FILE_PREVIEW_SCROLL_SCRIPT;
  const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  document.body.append(frame);
  await loaded;
  return {
    body: () => frame.contentDocument!.body,
    show: (draft: HtmlDraftUpdate) =>
      frame.contentWindow!.postMessage(htmlDraftMessage(draft), "*"),
    [Symbol.dispose]: () => frame.remove(),
  };
}

describe("the open page", () => {
  it("changes only where the edit is, keeping what the page's scripts did elsewhere", async () => {
    const html = `<!doctype html><title>Page</title>
<main><section id="count">0</section><h1>Old</h1><p>After</p></main>
<script>
  document.querySelector("#count").innerHTML = "<b>counted</b>";
  document.querySelector("p").dataset.seen = "yes";
</script>`;
    using page = await openPage(html);
    const paragraph = page.body().querySelector("p");
    const [before = "", after = ""] = html.split("<h1>Old</h1>");
    const edit = { before, replaced: "<h1>Old</h1>", after };
    const text = "<h1>Brand new</h1>\n<ul><li>One</li></ul><script>document.title = 'ran'</script>";
    const main = () => page.body().querySelector("main")?.innerHTML;

    page.show(update("edit", { edit, text: text.slice(0, 9), done: false }));
    await vi.waitFor(() =>
      expect(main()).toBe(
        '<section id="count"><b>counted</b></section><h1>Brand</h1><h1>Old</h1><p data-seen="yes">After</p>',
      ),
    );
    page.show(update("edit", { edit, text, done: true }));
    await vi.waitFor(() =>
      expect(main()).toBe(
        `<section id="count"><b>counted</b></section>${text}<p data-seen="yes">After</p>`,
      ),
    );
    expect(page.body().querySelector("p")).toBe(paragraph);
    expect(page.body().ownerDocument.title).toBe("Page");
  });

  it("replaces the page when the agent writes it anew", async () => {
    using page = await openPage(
      '<!doctype html><html><body class="old"><h1>Old</h1><p>Old text</p></body></html>',
    );
    const text =
      '<html><head><style>h1 { color: rgb(1, 2, 3) }</style></head><body class="new"><h1>New';
    page.show(update("write", { edit: null, text, done: false }));
    await vi.waitFor(() => expect(page.body().innerHTML).toBe("<h1>New</h1>"));
    expect(page.body().className).toBe("new");
    expect(getComputedStyle(page.body().querySelector("h1")!).color).toBe("rgb(1, 2, 3)");
  });

  it("does not run a script that is still being written", async () => {
    using page = await openPage("<title>Page</title><p>Old</p>");
    const text = "<title>Page</title><body><p>New</p><script>document.title = 'ran'; ";
    page.show(update("write", { edit: null, text, done: false }));
    await vi.waitFor(() => expect(page.body().querySelector("p")?.textContent).toBe("New"));
    expect(page.body().ownerDocument.title).toBe("Page");
  });

  it.each([
    { stays: true, where: "at the change" },
    { stays: false, where: "back where it was" },
  ])("is $where once an edit further down is written", async ({ stays }) => {
    const before = "<p>Text</p>".repeat(60);
    using page = await openPage(`${before}<footer>Old</footer>`);
    const edit = { before, replaced: "<footer>Old</footer>", after: "" };
    const text = "<footer>New footer</footer>";
    const scrolled = () => page.body().ownerDocument.defaultView!.scrollY;
    page.show(update("footer", { edit, text: "<footer>New", done: false }, stays));
    await vi.waitFor(() => expect(scrolled()).toBeGreaterThan(200));
    page.show(update("footer", { edit, text, done: true }, stays));
    await vi.waitFor(() => expect(page.body().textContent).toContain("New footer"));
    if (stays) expect(scrolled()).toBeGreaterThan(200);
    else expect(scrolled()).toBe(0);
  });

  it("leaves alone a finished edit that it already has", async () => {
    using page = await openPage("<h1>New</h1><p>Text</p>");
    const edit = { before: "", replaced: "<h1>Old</h1>", after: "<p>Text</p>" };
    page.show(update("saved", { edit, text: "<h1>New</h1><p>Added</p>", done: true }));
    page.show(update("next", { edit: null, text: "<body><p>Next", done: false }));
    await vi.waitFor(() => expect(page.body().innerHTML).toBe("<p>Next</p>"));
  });
});

it("follows the writing on a page that has no file yet, then shows the file from its top", async () => {
  const text = `<!doctype html><body><h1>Pricing</h1>${"<p>Plan</p>".repeat(60)}</body>`;
  const draft = (length: number, done = false) =>
    update("new", { edit: null, text: text.slice(0, length), done });
  const scrolls: Array<number> = [];
  const onMessage = ({ data }: MessageEvent) => {
    const scroll = readFilePreviewScroll(data);
    if (scroll) scrolls.push(scroll.y);
  };
  window.addEventListener("message", onMessage);
  using _listener = { [Symbol.dispose]: () => window.removeEventListener("message", onMessage) };
  using file = {
    src: URL.createObjectURL(new Blob([text + FILE_PREVIEW_SCROLL_SCRIPT], { type: "text/html" })),
    [Symbol.dispose]: () => URL.revokeObjectURL(file.src),
  };
  const view = (src: string | null, shown: HtmlDraftUpdate) => (
    <HtmlDraftContext value={shown}>
      <div className="flex h-75 w-100 flex-col">
        <FileDocument documentKey={src ?? "draft"} src={src} title="Page" />
      </div>
    </HtmlDraftContext>
  );

  await using screen = await render(view(null, draft(60)));
  await screen.rerender(view(null, draft(text.length - 20)));
  await vi.waitFor(() => expect(scrolls.at(-1)).toBeGreaterThan(200));
  await screen.rerender(view(null, draft(text.length, true)));
  await vi.waitFor(() => expect(scrolls.at(-1)).toBe(0));

  await screen.rerender(view(file.src, draft(text.length, true)));
  const sources = () =>
    [...screen.container.querySelectorAll("iframe")].map((frame) => frame.getAttribute("src"));
  await vi.waitFor(() => expect(sources()).toEqual([file.src]));
});
