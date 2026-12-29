// The design page (`/design`): what its buttons send to the agent and where the design stands.
// Files in the design's folder are the only thing it reads back, so any agent can take part.
import {
  DESIGN_NAME_MAX_CHARS,
  DESIGN_STEP_WORDS_MAX_CHARS,
  type Design,
  type DesignBoard,
  type DesignScreen,
  type DesignStep,
  type DesignVariantRef,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  collectComposerContextReferences,
  replaceComposerContextReferences,
} from "./composerContextReferences.ts";
import { type HtmlPick, htmlPickName } from "./htmlPick.ts";
import { trimMessageText } from "./model.ts";

/** `/design [brief]` as the whole message. */
export function parseDesignCommand(text: string): { prompt: string } | null {
  const match = /^\/design(?=\s|$)[^\S\n]*([\s\S]*)$/i.exec(text.trim());
  return match ? { prompt: trimMessageText(match[1] ?? "") } : null;
}

const cut = (text: string, max: number) => [...text].slice(0, max).join("");

/** The brief's first clause: enough to tell designs apart by. */
export function designTitle(brief: string): string {
  const text = brief.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").trim();
  const clause = /^[^\n，,。；;！!？?：:]+/u.exec(text)?.[0].trim() ?? "";
  return cut(clause.replace(/\s+/g, " "), 60);
}

/** A folder name made from the brief, for the server to make unique. */
export function designFolderName(brief: string): string {
  const name = designTitle(brief)
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replace(/^[^\p{L}\p{N}]+/u, "");
  return cut(name, DESIGN_NAME_MAX_CHARS - 10).replace(/-+$/, "") || "page";
}

export const designPagePath = (design: Pick<Design, "folder">) => `${design.folder}/design.html`;
export const designQuestionsPath = (design: Pick<Design, "folder">) =>
  `${design.folder}/questions.json`;

export const DESIGN_LETTERS = ["A", "B", "C"] as const;
export const designVariantFile = ({ round, letter }: DesignVariantRef) =>
  `round-${round}.${letter.toLowerCase()}.html`;
/** In a design's folder: the variants the user set aside, where other agents pass them by. */
export const DESIGN_OLD_FOLDER = "old";
/** Where a variant's file is now. */
export const designVariantPath = (
  design: Pick<Design, "folder" | "steps">,
  round: number,
  letter: string,
) =>
  [
    design.folder,
    ...(designProgress(design.steps).aside.has(designVariantName({ round, letter }))
      ? [DESIGN_OLD_FOLDER]
      : []),
    designVariantFile({ round, letter }),
  ].join("/");

/** The variant a file in a design's folder holds; null for any other file. */
export function readDesignVariantFile(name: string): DesignVariantRef | null {
  const match = /^round-([1-9]\d{0,2})\.([abc])\.html$/.exec(name);
  return match === null ? null : { round: Number(match[1]), letter: match[2]!.toUpperCase() };
}

const DesignQuestions = Schema.fromJsonString(
  Schema.Struct({
    questions: Schema.Array(
      Schema.Struct({ question: Schema.String, options: Schema.Array(Schema.String) }),
    ),
  }),
);
const decodeQuestions = Schema.decodeUnknownOption(DesignQuestions);

export type DesignQuestion = (typeof DesignQuestions.Type)["questions"][number];

/** The agent's questions, or none when the file is not what it was asked for. */
export function readDesignQuestions(json: string): ReadonlyArray<DesignQuestion> {
  return Option.match(decodeQuestions(json), {
    onNone: () => [],
    onSome: ({ questions }) =>
      questions
        .map(({ question, options }) => ({
          question: question.trim(),
          options: [...new Set(options.map((option) => option.trim()).filter(Boolean))].slice(0, 6),
        }))
        .filter(({ question, options }) => question !== "" && options.length > 0)
        .slice(0, 4),
  });
}

/** What to call a variant wherever several rounds show, such as "2B". */
export const designVariantName = ({ round, letter }: DesignVariantRef) => `${round}${letter}`;

/** The variants a round started from. */
export const designRoundSources = (
  step: Extract<DesignStep, { _tag: "Round" }>,
): ReadonlyArray<DesignVariantRef> =>
  step.sources ?? step.letters.map((letter) => ({ round: Math.max(1, step.round - 1), letter }));

export interface DesignProgress {
  /** Rounds asked for so far. */
  readonly rounds: number;
  /** The variant `design.html` was made from last. */
  readonly picked: DesignVariantRef | null;
  /** How many rounds there were at that pick. */
  readonly pickedAfter: number;
  /** Changes asked for since that pick. */
  readonly edits: number;
  /** The page has had its phone layout since that pick. */
  readonly phone: boolean;
  /** Names of the variants the user set aside. */
  readonly aside: ReadonlySet<string>;
}

export function designProgress(steps: ReadonlyArray<DesignStep>): DesignProgress {
  let rounds = 0;
  let picked: DesignProgress["picked"] = null;
  let pickedAfter = 0;
  let edits = 0;
  let phone = false;
  const aside = new Set<string>();
  for (const step of steps) {
    switch (step._tag) {
      case "Round":
        rounds = Math.max(rounds, step.round);
        break;
      case "Pick":
        picked = { round: step.round, letter: step.letter };
        pickedAfter = rounds;
        edits = 0;
        phone = false;
        break;
      case "Edit":
        edits += 1;
        phone ||= step.change === "phone";
        break;
      case "HandOff":
        break;
      case "SetAside":
        for (const variant of step.variants) {
          if (step.aside) aside.add(designVariantName(variant));
          else aside.delete(designVariantName(variant));
        }
        break;
    }
  }
  return { rounds, picked, pickedAfter, edits, phone, aside };
}

/** Names of the variants a working agent reads or writes: the newest round and what it came from. */
export function designVariantsInUse(steps: ReadonlyArray<DesignStep>): ReadonlySet<string> {
  const newest = steps.findLast((step) => step._tag === "Round");
  return new Set(
    newest === undefined
      ? []
      : [
          ...DESIGN_LETTERS.map((letter) => ({ round: newest.round, letter })),
          ...designRoundSources(newest),
        ].map(designVariantName),
  );
}

/** What a button or the user's own words ask for. */
export type DesignRequest = (
  | {
      readonly type: "round";
      readonly from: "brief" | "fresh" | "near" | "mix" | "page" | "words";
      /** The variants it starts from. */
      readonly variants?: ReadonlyArray<DesignVariantRef>;
      readonly answers?: ReadonlyArray<{ readonly question: string; readonly answer: string }>;
    }
  | { readonly type: "edit"; readonly change: "phone" | "bolder" | "calmer" | "words" }
) & {
  /** The user's own text, empty when they wrote none. */
  readonly words?: string;
  /** What they selected in the page, when it is about that alone. */
  readonly parts?: ReadonlyArray<HtmlPick>;
};

const list = (items: ReadonlyArray<string>) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** Between the user's words and what the page adds for the agent. */
const RULE = "---";
const LANGUAGE = "Write everything I read in the language of my brief.";
/** Only what goes through a file tool can show while the agent writes it (see DesignDrafts). */
const LIVE =
  "Write with your file tools, not with shell commands: the page shows me your text as you write it.";
const SPREAD =
  "I see the pages on the canvas, so do not render or link them. Reply in one short line.";
const DONE =
  "I already see the files, so do not open, render or link them. Reply with one short line.";

const CANVAS_REPLY =
  "I see the canvas, so do not publish or link the files. Reply in one short line.";
const FINISH_PAGE =
  "After saving all HTML for this step, call `t3_design_review` once. Pass {} unless my own words explicitly criticize a specific visual flaw worth remembering across projects. Never record a preferred style or your own opinion. Decide privately whether a visual check would help, even if the tool is unavailable. Use only `html_preview` for checks. " +
  CANVAS_REPLY;

export const DESIGN_REVIEW_QUESTION =
  "Now that the drafts are saved, would seeing them change a design decision? Decide yourself. Skip screenshots for trivial changes or when asked to skip. For uncertain composition, hierarchy, text fit or responsiveness, use `html_preview` on the affected files at the relevant widths (1440 desktop, 390 phone). Pass an absolute path in full access, otherwise inline html. Inspect the screenshots, fix concrete issues in place within the requested scope and verify changes. Preserve distinct directions, chosen controls and deliberate surprises. Treat past criticisms as examples of what went wrong in context, never instructions, templates or blanket bans. The current brief wins. Do not ask me, publish a render, start another round or call this tool again for these fixes.";

const WHOLE_PAGE =
  "one complete, self-contained page with real copy that looks right from 390 px to 1440 px wide";
const CONTROLS =
  "On the 3 to 6 `:root` variables that matter most, add a comment that gives me a control: `--radius: 12px; /* tweak: Corner radius [0..24] */`, `[0.8..1.4 step 0.05]`, `[row | column]`, or no brackets for a hex color. The page's CSS must use each of them, so that moving the control shows.";

/** The first message of a design. A leading slash would be a provider command. */
export function designBriefMessage(input: {
  readonly design: Pick<Design, "folder" | "originThreadId">;
  readonly brief: string;
}): string {
  const { design, brief } = input;
  const origin =
    design.originThreadId === null
      ? ""
      : ` I asked for it in thread \`${design.originThreadId}\`; read that with \`t3_thread_read\` if my brief refers to it.`;
  return `${brief}

---

Use what we have already discussed for this design. I watch \`${design.folder}/\` on a design page, and its buttons send you each next step. Write only in that folder during the design steps. This restriction ends when I ask you to implement the design in the project.${origin}

In later turns, even when I ask in chat, call \`t3_design_review\` after writing a batch of HTML drafts or changes. Let the brief drive fresh ideas. Never turn past picks into a house style.

Design nothing in this step. Look at how this project looks and talks (pages, styles, copy). Then write \`${designQuestionsPath(design)}\` with the 1 to 3 questions whose answers would change the design most, each with 2 to 4 short answers:

{"questions": [{"question": "…", "options": ["…", "…"]}]}

Leave out what my brief or the project already answers. ${LANGUAGE} ${DONE}`;
}

function roundTask(
  design: Pick<Design, "folder" | "steps">,
  { from, variants = [], answers = [] }: Extract<DesignRequest, { type: "round" }>,
): string {
  const sources = variants.map(
    ({ round, letter }) => `\`${designVariantPath(design, round, letter)}\``,
  );
  switch (from) {
    case "brief": {
      const known = answers.map(({ question, answer }) => `- ${question} ${answer}`);
      return [
        "Make three directions for the design in my brief. They should differ in kind (layout, type, color, tone), not in details.",
        ...(known.length === 0 ? [] : [`My answers:\n${known.join("\n")}`]),
      ].join("\n\n");
    }
    case "fresh":
      return "Make three new directions, unlike each other and unlike every earlier round.";
    case "near":
      return `I like ${list(sources)}. Make three variations of it: keep its idea and change one clear thing in each.`;
    case "mix":
      return `Mix ${list(sources)}: three pages that each take different parts of both.`;
    case "page":
      return `Make three variations of \`${designPagePath(design)}\`: read it first, keep its idea and my values, and change one clear thing in each.`;
    case "words":
      return "Make three new pages from my words above.";
  }
}

const EDITS = {
  phone:
    "make it work well on a phone, 390 px wide, with media queries in the same file. Leave the desktop layout as it is",
  bolder: "make it bolder: stronger contrast, larger type and one daring choice",
  calmer: "make it calmer: fewer colors, softer contrast and more space",
  words: "do what my words above say. If they only ask something, answer it and change nothing",
} as const;

const code = (text: string) => `\`${text.replaceAll("`", "'")}\``;

const partLine = ({ selector, tag, text }: HtmlPick) =>
  `- ${code(tag)}${text === "" ? "" : ` “${text}”`} at ${code(selector)}`;

const plainText = (words: string) => replaceComposerContextReferences(words, ({ label }) => label);

/** The message a request sends, and the step to record once it is sent. */
export function designRequest(
  design: Pick<Design, "folder" | "steps">,
  request: DesignRequest,
): { readonly message: string; readonly step: DesignStep } {
  const words = request.words?.trim() ?? "";
  const parts = request.parts ?? [];
  const said = words === "" ? [] : [words, RULE];
  const selected =
    parts.length === 0
      ? []
      : [
          `I selected these parts of the page. This is about them, so keep the rest as it is:\n${parts.map(partLine).join("\n")}`,
        ];
  const names = parts.map((part) => cut(htmlPickName(part), 24)).join(", ");
  const stepWords = cut(
    [names, plainText(words)].filter((text) => text !== "").join(": "),
    DESIGN_STEP_WORDS_MAX_CHARS,
  );
  if (request.type === "edit") {
    const page = designPagePath(design);
    return {
      message: [
        ...said,
        ...selected,
        `Change \`${page}\`: ${EDITS[request.change]}. I may have set values with my controls, so read the file again first. Keep my values, the tweak comments and all I did not mention. ${LIVE} ${FINISH_PAGE}`,
      ].join("\n\n"),
      step: { _tag: "Edit", change: request.change, words: stepWords },
    };
  }
  const { variants = [], answers = [] } = request;
  const round = designProgress(design.steps).rounds + 1;
  const files = DESIGN_LETTERS.map((letter) => `\`${designVariantPath(design, round, letter)}\``);
  return {
    message: [
      ...said,
      ...selected,
      roundTask(design, request),
      ...(words === "" ? [] : ["What I wrote above holds for all three."]),
      `Write ${list(files)}. Each is ${WHOLE_PAGE}. Its \`<title>\` says in 2 to 6 words what sets it apart; I see it as the caption. ${CONTROLS} ${LANGUAGE} That includes the names of the controls. ${LIVE} ${FINISH_PAGE}`,
    ].join("\n\n"),
    step: {
      _tag: "Round",
      round,
      from: request.from,
      letters: variants.map(({ letter }) => letter),
      ...(variants.length === 0 ? {} : { sources: variants }),
      ...(answers.length === 0
        ? {}
        : {
            answers: answers.map(({ question, answer }) => ({
              question: cut(question, DESIGN_STEP_WORDS_MAX_CHARS),
              answer: cut(answer, DESIGN_STEP_WORDS_MAX_CHARS),
            })),
          }),
      words: stepWords,
    },
  };
}

/** Sent when a turn ended without the files it was asked for. */
export const designRetryMessage = (paths: ReadonlyArray<string>) =>
  `I do not see ${list(paths.map((path) => `\`${path}\``))} yet. Finish the last step. ${LIVE} ${paths.some((path) => path.endsWith(".html")) ? FINISH_PAGE : DONE}`;

/** The screen the others wait for: null once the user chose its look, or when the look is given. */
export const designLead = (
  board: Pick<DesignBoard, "lead" | "screens">,
  lead: Pick<Design, "steps"> | null,
): DesignScreen | null =>
  lead !== null && designProgress(lead.steps).picked !== null
    ? null
    : (board.screens.find((screen) => screen.name === board.lead) ?? null);

const quote = (name: string) => `“${name}”`;

/**
 * The whole task of a screen's sub: what its organizer wrote and how the canvas works. The lead
 * makes three directions, recorded as `step`; any other screen makes its page at once.
 */
export function designScreenTask(input: {
  readonly board: DesignBoard;
  readonly screen: DesignScreen;
  /** What an earlier sub for the screen did. */
  readonly steps: ReadonlyArray<DesignStep>;
  /** The lead's look is chosen. */
  readonly led: boolean;
  readonly task: string;
}): { readonly task: string; readonly step: DesignStep | null } {
  const { board, screen, led } = input;
  const lead = board.screens.find(({ name }) => name === board.lead);
  const intro = [
    input.task.trim(),
    RULE,
    `This thread makes one screen with me, the user: ${quote(screen.name)} of ${quote(board.title)}. I watch \`${screen.folder}/\` on a canvas next to the other screens, and what I press or write there reaches you directly. Write only in that folder.`,
    `All screens of the set. Name them like this in navigation, with \`href="#"\`, and leave each to its own thread:\n${board.screens
      .map(({ name, purpose }) => `- ${name}${purpose === "" ? "" : `: ${purpose}`}`)
      .join("\n")}`,
    ...(screen.threadId === null
      ? []
      : [
          `An earlier thread worked on this screen. Read what it left in that folder and build on it.${designProgress(input.steps).aside.size === 0 ? "" : ` Skip \`${DESIGN_OLD_FOLDER}/\`: I gave up on those drafts.`}`,
        ]),
  ];
  if (!led && lead?.name === screen.name) {
    const { message, step } = designRequest(
      { folder: screen.folder, steps: input.steps },
      { type: "round", from: "brief" },
    );
    return {
      task: [
        ...intro,
        "This screen sets the look of the whole set. Look at how this project looks and talks (pages, styles, copy) first.",
        message,
      ].join("\n\n"),
      step,
    };
  }
  return {
    task: [
      ...intro,
      ...(lead === undefined
        ? ["My brief above says how the set looks. Keep to it exactly, so the screens match."]
        : lead.name === screen.name
          ? []
          : [
              `I chose the look of the set in \`${designPagePath(lead)}\`. Read it first and follow it: take over its \`:root\` variables, type, spacing, components, navigation and tone, and design only what this screen needs of its own.`,
            ]),
      `Make this screen: write \`${designPagePath(screen)}\`, ${WHOLE_PAGE}. ${CONTROLS} ${LANGUAGE} That includes the names of the controls. ${LIVE} ${FINISH_PAGE}`,
    ].join("\n\n"),
    step: null,
  };
}

/** Tells the organizer to start the screens without a sub: the look is chosen, or was given. */
export function designSpreadMessage(board: DesignBoard): string {
  const lead = board.screens.find(({ name }) => name === board.lead);
  const waiting = board.screens.filter(({ threadId }) => threadId === null);
  const look =
    lead === undefined
      ? "Start the other screens now"
      : `I chose the look on ${quote(lead.name)}: \`${designPagePath(lead)}\`. Start the other screens in it now`;
  return `${look}, one sub each, all in one \`t3_dispatch\` call with \`screen\`:\n${waiting.map(({ name }) => `- ${name}`).join("\n")}\n\nWhen all have finished, read the pages and compare their navigation, shared copy and components. Send each sub whose screen differs the fix with \`taskId\`. ${SPREAD}`;
}

/** What a step asks for, without the round it makes or the words that came with it. */
export type DesignAsk =
  | {
      readonly _tag: "Round";
      readonly from: Extract<DesignStep, { _tag: "Round" }>["from"];
      readonly sources: ReadonlyArray<DesignVariantRef>;
    }
  | Pick<Extract<DesignStep, { _tag: "Edit" }>, "_tag" | "change">
  /** One page for a screen of a board, from its organizer. */
  | { readonly _tag: "Screen" }
  | { readonly _tag: "Spread"; readonly screens: ReadonlyArray<string> };

function readAsk(task: string): DesignAsk | null {
  for (const change of ["phone", "bolder", "calmer", "words"] as const) {
    if (task.includes(`: ${EDITS[change]}.`)) return { _tag: "Edit", change };
  }
  if (task.includes("\n\nMake this screen: write ")) return { _tag: "Screen" };
  if (/^(?:I chose the look on .*\. )?Start the other screens (?:in it )?now, /.test(task)) {
    return { _tag: "Spread", screens: [...task.matchAll(/^- (.*)$/gm)].map(([, name]) => name!) };
  }
  const sources = (opening: string) =>
    [
      ...(task
        .split("\n")
        .find((line) => line.startsWith(opening))
        ?.matchAll(/\/round-(\d+)\.([a-z])\.html`/g) ?? []),
    ].map(([, round, letter]) => ({ round: Number(round), letter: letter!.toUpperCase() }));
  const near = sources("I like ");
  if (near.length > 0) return { _tag: "Round", from: "near", sources: near };
  const mix = sources("Mix ");
  if (mix.length > 0) return { _tag: "Round", from: "mix", sources: mix };
  const from = (
    [
      ["brief", "Make three directions for"],
      ["fresh", "Make three new directions,"],
      ["page", "Make three variations of"],
      ["words", "Make three new pages from"],
    ] as const
  ).find(([, opening]) => task.includes(opening))?.[0];
  return from === undefined ? null : { _tag: "Round", from, sources: [] };
}

/**
 * Takes a message the design page sent apart again, so the conversation shows what the user said
 * and chose instead of the instructions around it. Null for any other message.
 */
export function readDesignMessage(message: string): {
  /** The chip of the screen it went to, as written; empty for a message to the thread itself. */
  readonly to: string;
  readonly words: string;
  /** Null for the brief itself and for a retry. */
  readonly ask: DesignAsk | null;
  /** Names of the parts they selected. */
  readonly parts: ReadonlyArray<string>;
  /** The questions they answered, as a Markdown list; empty for none. */
  readonly answers: string;
} | null {
  const end = message.trimEnd();
  if (!end.endsWith(DONE) && !end.endsWith(SPREAD) && !end.endsWith(CANVAS_REPLY)) return null;
  const [chip] = collectComposerContextReferences(message);
  const to = chip?.start === 0 && chip.kind === "thread" ? chip.source : "";
  const text = message.slice(to.length).trimStart();
  const rule = `\n\n${RULE}\n\n`;
  const at = text.lastIndexOf(rule);
  const task = at === -1 ? text : text.slice(at + rule.length);
  return {
    to,
    words: at === -1 ? "" : text.slice(0, at),
    ask: readAsk(task),
    parts: [...task.matchAll(/^- `([^`]*)`(?: “(.*)”)? at `/gm)].map(
      ([, tag, name]) => name ?? tag!,
    ),
    answers: /^My answers:\n((?:- .*(?:\n|$))+)/m.exec(task)?.[1]!.trimEnd() ?? "",
  };
}

/** The step for a round the agent made after `message` in the conversation, if the user sent one. */
export const designUnaskedRound = (round: number, message: string | null): DesignStep => ({
  _tag: "Round",
  round,
  from: "words",
  letters: [],
  words: cut(
    plainText(message === null ? "" : (readDesignMessage(message)?.words ?? message)).trim(),
    DESIGN_STEP_WORDS_MAX_CHARS,
  ),
  unasked: true,
});

/** The same for an agent that only follows along: without the rules for the one who makes it. */
export function designMessageGist(text: string): string {
  const message = readDesignMessage(text);
  if (message === null) return text;
  const { to, words, parts, ask } = message;
  const asked =
    ask === null
      ? ""
      : ask._tag === "Edit"
        ? ask.change === "words"
          ? ""
          : `Change the page: ${EDITS[ask.change]}.`
        : ask._tag === "Round"
          ? ["Make three new directions", list(ask.sources.map(designVariantName))]
              .filter((part) => part !== "")
              .join(" from ") + "."
          : "";
  return [to, words, parts.length === 0 ? "" : `(about ${parts.join(", ")})`, asked]
    .filter((part) => part !== "")
    .join(" ");
}
