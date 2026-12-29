import type { DesignDraftEvent } from "@t3tools/contracts/designs";
import { expect, it } from "vite-plus/test";

import { NO_DESIGN_DRAFTS, reduceDesignDrafts } from "./designDrafts.ts";

const after = (...events: DesignDraftEvent[]) =>
  events.reduce(reduceDesignDrafts, NO_DESIGN_DRAFTS);
const start = (id: string, path: string, text = ""): DesignDraftEvent => ({
  _tag: "Start",
  id,
  path,
  edit: null,
  text,
});

it("keeps what each page got, and what became of it", () => {
  const drafts = after(
    { _tag: "Reset" },
    start("1", "a.html", "<h1>"),
    { _tag: "Text", id: "1", text: "Hi" },
    { _tag: "End", id: "1", written: true },
    start("2", "b.html"),
    { _tag: "Text", id: "gone", text: "?" },
  );
  expect(drafts).toMatchObject({
    "a.html": { text: "<h1>Hi", state: "written", stops: 0 },
    "b.html": { text: "", state: "writing" },
  });
});

it("counts the times a page must go back to its file, also after a lost connection", () => {
  const stopped = after(start("1", "a.html"), { _tag: "End", id: "1", written: false });
  expect(stopped["a.html"]).toMatchObject({ state: "stopped", stops: 1 });
  const again = [start("2", "a.html"), { _tag: "Reset" } as const, start("2", "a.html", "<h1>")];
  expect(again.reduce(reduceDesignDrafts, stopped)["a.html"]).toMatchObject({
    text: "<h1>",
    state: "writing",
    stops: 2,
  });
});
