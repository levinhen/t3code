import * as Schema from "effect/Schema";

import { IsoDateTime, PositiveInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** The thread holds the full words; a step only names them. */
export const DESIGN_STEP_WORDS_MAX_CHARS = 200;
export const DESIGN_NAME_MAX_CHARS = 40;
export const DESIGN_SCREEN_NAME_MAX_CHARS = 40;
export const DESIGN_SCREEN_PURPOSE_MAX_CHARS = 300;
/** Each one is a live page on the canvas. */
export const DESIGN_SCREENS_MAX = 12;

const DesignLetter = Schema.String.check(Schema.isPattern(/^[A-Z]$/));
const DesignWords = Schema.String.check(Schema.isMaxLength(DESIGN_STEP_WORDS_MAX_CHARS));

/** One page of a round. */
export const DesignVariantRef = Schema.Struct({ round: PositiveInt, letter: DesignLetter });
export type DesignVariantRef = typeof DesignVariantRef.Type;

/**
 * What the user did on the design page, in order, and rounds the agent made without a request from
 * there: the page reads its state from these alone.
 */
export const DesignStep = Schema.Union([
  /** Asked for the variants `round-<round>.a.html`, `.b.html` and `.c.html`. */
  Schema.TaggedStruct("Round", {
    round: PositiveInt,
    /** `near` and `mix` start from `letters` of earlier rounds, `page` from the chosen page. */
    from: Schema.Literals(["brief", "fresh", "near", "mix", "page", "words"]),
    letters: Schema.Array(DesignLetter),
    /** The same with their rounds, which may differ. Steps recorded before the canvas lack it. */
    sources: Schema.optionalKey(Schema.Array(DesignVariantRef)),
    /** What the user picked of the agent's questions about the brief. */
    answers: Schema.optionalKey(
      Schema.Array(Schema.Struct({ question: DesignWords, answer: DesignWords })),
    ),
    /** The agent made it after words in the conversation, so it may have fewer than three pages. */
    unasked: Schema.optionalKey(Schema.Boolean),
    words: DesignWords,
  }),
  /** Made a variant the page, `design.html`. */
  Schema.TaggedStruct("Pick", { round: PositiveInt, letter: DesignLetter }),
  /** Asked for a change to the page. */
  Schema.TaggedStruct("Edit", {
    change: Schema.Literals(["phone", "bolder", "calmer", "words"]),
    words: DesignWords,
  }),
  Schema.TaggedStruct("HandOff", {}),
  /** Moved variants into the folder's `old/`, or back out of it. */
  Schema.TaggedStruct("SetAside", {
    variants: Schema.Array(DesignVariantRef),
    aside: Schema.Boolean,
  }),
]);
export type DesignStep = typeof DesignStep.Type;

/** A design made step by step on a thread's design page. The thread does the work; the folder holds it. */
export const Design = Schema.Struct({
  threadId: ThreadId,
  /** In the thread's workspace, such as `design/pricing-page`. */
  folder: TrimmedNonEmptyString,
  /** What this design is for; absent on designs whose thread itself was named for the brief. */
  title: Schema.optionalKey(TrimmedNonEmptyString),
  /** For a screen's sub or an older separate design thread, the thread it came from. */
  originThreadId: Schema.NullOr(ThreadId),
  steps: Schema.Array(DesignStep),
  createdAt: IsoDateTime,
});
export type Design = typeof Design.Type;

const DesignScreenName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(DESIGN_SCREEN_NAME_MAX_CHARS),
);

/** One screen of a board. Its sub makes it as an ordinary design in `folder`. */
export const DesignScreen = Schema.Struct({
  name: DesignScreenName,
  purpose: Schema.String.check(Schema.isMaxLength(DESIGN_SCREEN_PURPOSE_MAX_CHARS)),
  /** In the thread's workspace, such as `design/reading-app/login`. */
  folder: TrimmedNonEmptyString,
  /** The sub that makes it; null until one was started. */
  threadId: Schema.NullOr(ThreadId),
});
export type DesignScreen = typeof DesignScreen.Type;

/** Screens designed together on the canvas of the thread that organizes them. */
export const DesignBoard = Schema.Struct({
  threadId: ThreadId,
  title: TrimmedNonEmptyString,
  /** Holds the folders of its screens. */
  folder: TrimmedNonEmptyString,
  screens: Schema.Array(DesignScreen),
  /** The screen whose look the others follow once the user chose it; null when it is given. */
  lead: Schema.NullOr(DesignScreenName),
  createdAt: IsoDateTime,
});
export type DesignBoard = typeof DesignBoard.Type;

/** The latest designs, newest first. */
export const DesignsSnapshot = Schema.Struct({
  designs: Schema.Array(Design),
  boards: Schema.optionalKey(Schema.Array(DesignBoard)),
});
export type DesignsSnapshot = typeof DesignsSnapshot.Type;

export const DesignCreateInput = Schema.Struct({
  /** The thread that makes the design. */
  threadId: ThreadId,
  /** The folder's name; the server adds a number when an earlier design has it. */
  name: Schema.String.check(
    Schema.isMaxLength(DESIGN_NAME_MAX_CHARS),
    Schema.isPattern(/^[\p{L}\p{N}][\p{L}\p{M}\p{N}-]*$/u),
  ),
  title: Schema.optionalKey(TrimmedNonEmptyString),
  originThreadId: Schema.NullOr(ThreadId),
});
export type DesignCreateInput = typeof DesignCreateInput.Type;

/** Older clients address the newest design by thread alone. */
const DesignTarget = { threadId: ThreadId, folder: Schema.optionalKey(TrimmedNonEmptyString) };
export const DesignAddStepInput = Schema.Struct({ ...DesignTarget, step: DesignStep });
export type DesignAddStepInput = typeof DesignAddStepInput.Type;

/** Moves variants' files into the design folder's `old/`, or back when `aside` is false. */
export const DesignSetAsideInput = Schema.Struct({
  ...DesignTarget,
  variants: Schema.Array(DesignVariantRef).check(Schema.isMinLength(1), Schema.isMaxLength(300)),
  aside: Schema.Boolean,
});
export type DesignSetAsideInput = typeof DesignSetAsideInput.Type;

export const DesignDraftsInput = Schema.Struct({ threadId: ThreadId });
export type DesignDraftsInput = typeof DesignDraftsInput.Type;

/** What the agent is writing into a design's pages before it saves them. */
export const DesignDraftEvent = Schema.Union([
  /** First on every subscription: drafts from an earlier one are gone. */
  Schema.TaggedStruct("Reset", {}),
  Schema.TaggedStruct("Start", {
    id: Schema.String,
    /** In the thread's workspace, such as `design/pricing-page/round-1.a.html`. */
    path: Schema.String,
    /** The part of the page `text` replaces and what is around it; null when `text` is the page. */
    edit: Schema.NullOr(
      Schema.Struct({ before: Schema.String, replaced: Schema.String, after: Schema.String }),
    ),
    text: Schema.String,
  }),
  /** More text, after what came before. */
  Schema.TaggedStruct("Text", { id: Schema.String, text: Schema.String }),
  /** `written` is false when the agent stopped partway, so the file stays as it was. */
  Schema.TaggedStruct("End", { id: Schema.String, written: Schema.Boolean }),
]);
export type DesignDraftEvent = typeof DesignDraftEvent.Type;

export class DesignError extends Schema.TaggedError<DesignError>()("DesignError", {
  reason: Schema.Literals(["missing", "unavailable", "in-use"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "missing":
        return "This thread has no design page.";
      case "in-use":
        return "The agent is still working with these pages.";
      case "unavailable":
        return "Design pages are unavailable.";
    }
  }
}
