import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesignBoard, DesignScreen, DesignStep } from "@t3tools/contracts/designs";
import { describe, expect, it } from "vite-plus/test";

import {
  designBriefMessage,
  designFolderName,
  designLead,
  designMessageGist,
  designProgress,
  designRequest,
  designTitle,
  designRetryMessage,
  designScreenTask,
  designSpreadMessage,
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
      aside: new Set(),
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
    expect(message).toContain("t3_design_review");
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
    expect(message).toContain("t3_design_review");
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
    expect(read(request)).toEqual({ to: "", words: "", ask, parts: [], answers: "" });
    const words = "Mix it up\n\n---\n\nI like the header";
    expect(read({ ...request, words })).toEqual({ to: "", words, ask, parts: [], answers: "" });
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
    expect(designRetryMessage(["a.html"])).toContain("t3_design_review");
    expect(designRetryMessage(["questions.json"])).not.toContain("t3_design_review");
    expect(readDesignMessage("Make three new directions, please\n\n---\n\nthanks")).toBeNull();
  });
});

describe("a set of screens", () => {
  const screen = (name: string, folder: string, threadId: string | null = null): DesignScreen => ({
    name,
    purpose: `${name} purpose`,
    folder: `design/app/${folder}`,
    threadId: threadId as ThreadId | null,
  });
  const board: DesignBoard = {
    threadId: "organizer" as ThreadId,
    title: "Reading app",
    folder: "design/app",
    screens: [screen("Sign in", "sign-in"), screen("List", "list", "list-sub")],
    lead: "List",
    createdAt: "2026-12-23T00:00:00.000Z",
  };
  const [signIn, listScreen] = board.screens as [DesignScreen, DesignScreen];

  it("waits for the lead until one of its directions is chosen", () => {
    expect(designLead(board, null)?.name).toBe("List");
    expect(designLead(board, { steps: [round(1)] })?.name).toBe("List");
    expect(
      designLead(board, { steps: [round(1), { _tag: "Pick", round: 1, letter: "A" }] }),
    ).toBeNull();
    expect(designLead({ ...board, lead: null }, null)).toBeNull();
  });

  it("asks the lead for three directions and any other screen for its page", () => {
    const lead = designScreenTask({
      board,
      screen: { ...listScreen, threadId: null },
      steps: [],
      led: false,
      task: "Saved articles.",
    });
    expect(lead.step).toMatchObject({ _tag: "Round", round: 1, from: "brief" });
    expect(lead.task).toContain("t3_design_review");
    expect(readDesignMessage(lead.task)).toMatchObject({
      words: "Saved articles.",
      ask: { _tag: "Round", from: "brief" },
    });
    const page = designScreenTask({ board, screen: signIn, steps: [], led: true, task: "Email." });
    expect(page.step).toBeNull();
    expect(page.task).toContain("t3_design_review");
    expect(page.task).toContain("the look of the set in `design/app/list/design.html`");
    expect(readDesignMessage(page.task)).toMatchObject({
      words: "Email.",
      ask: { _tag: "Screen" },
    });
  });

  it("names the screens that start once the look is chosen", () => {
    const message = designSpreadMessage(board);
    expect(message).toContain("`design/app/list/design.html`");
    const given = designSpreadMessage({ ...board, lead: null });
    expect(given).not.toContain("design.html");
    for (const spread of [message, given]) {
      expect(readDesignMessage(spread)).toMatchObject({
        words: "",
        ask: { _tag: "Spread", screens: ["Sign in"] },
      });
    }
  });

  it("keeps apart which screen a message went to and what the user said", () => {
    const chip = "[Sign in](t3-context://v1/thread/thread_one)";
    const { message } = designRequest(
      { folder: signIn.folder, steps: [] },
      { type: "edit", change: "words", words: "Larger button" },
    );
    expect(readDesignMessage(`${chip} ${message}`)).toMatchObject({
      to: chip,
      words: "Larger button",
      ask: { _tag: "Edit", change: "words" },
    });
    expect(designMessageGist(`${chip} ${message}`)).toBe(`${chip} Larger button`);
    const { message: mixed } = designRequest(
      { folder: signIn.folder, steps: [] },
      {
        type: "round",
        from: "mix",
        variants: [
          { round: 1, letter: "A" },
          { round: 2, letter: "C" },
        ],
      },
    );
    expect(designMessageGist(`${chip} ${mixed}`)).toBe(
      `${chip} Make three new directions from 1A and 2C.`,
    );
    expect(designMessageGist("Plain words")).toBe("Plain words");
  });
});
