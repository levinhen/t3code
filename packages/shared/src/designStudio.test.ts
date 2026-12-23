import type { DesignStep, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  designBriefMessage,
  designFolderName,
  designProgress,
  designRequest,
  designTitle,
  designRetryMessage,
  parseDesignCommand,
  readDesignMessage,
  readDesignQuestions,
  type DesignAsk,
  type DesignRequest,
} from "./designStudio.ts";

const round = (number: number, from: "brief" | "near" = "brief"): DesignStep => ({
  _tag: "Round",
  round: number,
  from,
  letters: [],
  words: "",
});

describe("parseDesignCommand", () => {
  it("takes only a message that starts with /design", () => {
    expect(parseDesignCommand(" /design a pricing page\nwith three plans ")).toEqual({
      prompt: "a pricing page\nwith three plans",
    });
    expect(parseDesignCommand("/DESIGN")).toEqual({ prompt: "" });
    expect(parseDesignCommand("/designer")).toBeNull();
    expect(parseDesignCommand("please /design a page")).toBeNull();
  });
});

describe("designFolderName", () => {
  it.each([
    ["Pricing page, three plans", "pricing-page"],
    ["定价页，三档价格，给独立开发者看", "定价页"],
    ["../../etc/passwd", "etc-passwd"],
    ["[Pricing](src/Pricing.tsx) again", "pricing-again"],
    ["🎨", "page"],
    ["", "page"],
    ["long ".repeat(20), "long-long-long-long-long-long"],
  ])("names %j %j", (brief, name) => {
    expect(designFolderName(brief)).toBe(name);
  });

  it("titles a design with the brief's first clause", () => {
    expect(designTitle("定价页，三档价格")).toBe("定价页");
    expect(designTitle("Pricing  page: three plans")).toBe("Pricing page");
  });
});

describe("designProgress", () => {
  it("counts the rounds, and the changes since the page was last made from a variant", () => {
    expect(designProgress([])).toMatchObject({ rounds: 0, picked: null });
    const pick: DesignStep = { _tag: "Pick", round: 1, letter: "B" };
    const edit: DesignStep = { _tag: "Edit", change: "words", words: "wider" };
    expect(designProgress([round(1), pick, edit, edit, round(2, "near")])).toEqual({
      rounds: 2,
      picked: { round: 1, letter: "B" },
      pickedAfter: 1,
      edits: 2,
      phone: false,
    });
    expect(designProgress([round(1), pick, edit, round(2), pick])).toMatchObject({
      pickedAfter: 2,
      edits: 0,
    });
  });

  it("drops the phone layout when another variant becomes the page", () => {
    const phone: DesignStep = { _tag: "Edit", change: "phone", words: "" };
    const pick = (letter: string): DesignStep => ({ _tag: "Pick", round: 1, letter });
    expect(designProgress([round(1), pick("A"), phone]).phone).toBe(true);
    expect(designProgress([round(1), pick("A"), phone, pick("B")]).phone).toBe(false);
  });
});

describe("designRequest", () => {
  const design = { folder: "design/pricing", steps: [round(1), round(2)] };

  it("names the files a round starts from and the ones it writes", () => {
    const { message, step } = designRequest(design, {
      type: "round",
      from: "mix",
      variants: [
        { round: 1, letter: "B" },
        { round: 2, letter: "C" },
      ],
    });
    expect(message).toContain(
      "`design/pricing/round-1.b.html` and `design/pricing/round-2.c.html`",
    );
    expect(message).toContain("`design/pricing/round-3.a.html`");
    expect(step).toEqual({
      _tag: "Round",
      round: 3,
      from: "mix",
      letters: ["B", "C"],
      sources: [
        { round: 1, letter: "B" },
        { round: 2, letter: "C" },
      ],
      words: "",
    });
  });

  it("puts the user's words first and keeps a short copy in the step", () => {
    const words = `/ ${"warmer ".repeat(60)}`;
    const { message, step } = designRequest(design, { type: "edit", change: "words", words });
    expect(message.startsWith(words.trim())).toBe(true);
    expect(message).toContain("`design/pricing/design.html`");
    expect(step._tag === "Edit" && step.words.length).toBe(200);
  });

  it("names what the user selected in the page, in the message and in the step", () => {
    const { message, step } = designRequest(design, {
      type: "edit",
      change: "words",
      words: "larger",
      parts: [{ selector: "body > main > button", tag: '<button class="buy">', text: "Buy now" }],
    });
    expect(message).toContain('- `<button class="buy">` “Buy now” at `body > main > button`');
    expect(step).toMatchObject({ words: "Buy now: larger" });
  });

  it("sends the answers the user gave", () => {
    const answers = [{ question: "Who is it for?", answer: "Teams" }];
    const { message, step } = designRequest(
      { folder: "design/pricing", steps: [] },
      { type: "round", from: "brief", answers },
    );
    expect(message).toContain("- Who is it for? Teams");
    expect(step).toMatchObject({ round: 1, answers });
  });
});

it("points the first message at the thread it came from only when there is one", () => {
  const message = (originThreadId: string | null) =>
    designBriefMessage({
      design: { folder: "design/pricing", originThreadId: originThreadId as ThreadId | null },
      brief: "Pricing page",
    });
  expect(message("thread-1")).toContain("`thread-1`");
  expect(message(null)).not.toContain("t3_thread_read");
});

describe("readDesignQuestions", () => {
  it("reads what the agent was asked to write and drops the rest", () => {
    expect(
      readDesignQuestions(
        JSON.stringify({
          questions: [
            { question: " Who? ", options: ["Teams", "Teams", " "] },
            { question: "Nothing to pick", options: [] },
          ],
        }),
      ),
    ).toEqual([{ question: "Who?", options: ["Teams"] }]);
  });

  it.each(["", "not json", "[]", '{"questions": "who"}'])("has none in %j", (json) => {
    expect(readDesignQuestions(json)).toEqual([]);
  });
});

describe("readDesignMessage", () => {
  const design = { folder: "design/定价页", steps: [round(1)] };
  const read = (request: DesignRequest) =>
    readDesignMessage(designRequest(design, request).message);
  const variants = (...names: string[]) =>
    names.map((name) => ({ round: Number(name[0]), letter: name[1]! }));

  it.each<[DesignRequest, DesignAsk]>([
    [
      { type: "round", from: "brief" },
      { _tag: "Round", from: "brief", sources: [] },
    ],
    [
      { type: "round", from: "fresh" },
      { _tag: "Round", from: "fresh", sources: [] },
    ],
    [
      { type: "round", from: "near", variants: variants("1B") },
      { _tag: "Round", from: "near", sources: variants("1B") },
    ],
    [
      { type: "round", from: "mix", variants: variants("1A", "2C") },
      { _tag: "Round", from: "mix", sources: variants("1A", "2C") },
    ],
    [
      { type: "round", from: "page" },
      { _tag: "Round", from: "page", sources: [] },
    ],
    [
      { type: "round", from: "words" },
      { _tag: "Round", from: "words", sources: [] },
    ],
    [
      { type: "edit", change: "phone" },
      { _tag: "Edit", change: "phone" },
    ],
    [
      { type: "edit", change: "bolder" },
      { _tag: "Edit", change: "bolder" },
    ],
    [
      { type: "edit", change: "calmer" },
      { _tag: "Edit", change: "calmer" },
    ],
    [
      { type: "edit", change: "words" },
      { _tag: "Edit", change: "words" },
    ],
  ])("reads back what %j asked for, with and without words", (request, ask) => {
    expect(read(request)).toEqual({ words: "", ask, parts: [], answers: "" });
    const words = "Mix it up\n\n---\n\nI like the header";
    expect(read({ ...request, words })).toEqual({ words, ask, parts: [], answers: "" });
  });

  it("names the selected parts and keeps the answers", () => {
    const button = { selector: "main > button", tag: "<button>", text: "Buy `now`" };
    const image = { selector: "main > img", tag: "<img>", text: "" };
    expect(read({ type: "edit", change: "bolder", parts: [button, image] })?.parts).toEqual([
      "Buy `now`",
      "<img>",
    ]);
    expect(
      read({
        type: "round",
        from: "brief",
        answers: [
          { question: "Who is it for?", answer: "Teams" },
          { question: "Tone?", answer: "Calm" },
        ],
      })?.answers,
    ).toBe("- Who is it for? Teams\n- Tone? Calm");
  });

  it("reads the brief and a retry, and leaves other messages alone", () => {
    const brief = designBriefMessage({
      design: { folder: "design/pricing", originThreadId: null },
      brief: "Pricing page",
    });
    expect(readDesignMessage(brief)).toMatchObject({ words: "Pricing page", ask: null });
    expect(readDesignMessage(designRetryMessage(["a.html"]))).toMatchObject({
      words: "",
      ask: null,
    });
    expect(readDesignMessage("Make three new directions, please\n\n---\n\nthanks")).toBeNull();
  });
});
