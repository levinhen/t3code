import type { Design, DesignStep } from "@t3tools/contracts/designs";
import {
  type DesignAsk,
  designProgress,
  designRoundSources,
  designVariantName,
  readDesignMessage,
} from "@t3tools/shared/designStudio";
import { type HtmlTweak, readHtmlTweaks } from "@t3tools/shared/htmlTweaks";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

type LabeledStep = DesignAsk | Exclude<DesignStep, { _tag: DesignAsk["_tag"] }>;

function stepLabel(step: LabeledStep, m: MessageResolver): string | null {
  switch (step._tag) {
    case "Round": {
      const [first = "", second = ""] = step.sources.map(designVariantName);
      switch (step.from) {
        case "brief":
          return m(msg("Three directions"));
        case "fresh":
          return m(msg("Three new ones"));
        case "near":
          return m(msg`Three like ${{ letter: first }}`);
        case "mix":
          return m(msg`Mixed ${{ first }} and ${{ second }}`);
        case "page":
          return m(msg("Three more from the page"));
        case "words":
          return null;
      }
    }
    case "Pick":
      return m(msg`Chose ${{ letter: designVariantName(step) }}`);
    case "Edit":
      switch (step.change) {
        case "phone":
          return m(msg("Added the phone layout"));
        case "bolder":
          return m(msg("Bolder"));
        case "calmer":
          return m(msg("Calmer"));
        case "words":
          return null;
      }
    case "Screen":
      return m(msg("Make this screen"));
    case "Spread":
      return m(msg`Start the other screens: ${{ screens: step.screens.join(", ") }}`);
    case "HandOff":
    case "SetAside":
      return null;
  }
}

/** What one step did, in the user's language: a button's name, their own words, or both. */
export function designStepText(step: DesignStep, m: MessageResolver): string | null {
  const label = stepLabel(
    step._tag === "Round" ? { ...step, sources: designRoundSources(step) } : step,
    m,
  );
  const words = "words" in step && step.words !== "" ? `“${step.words}”` : null;
  return label !== null && words !== null ? `${label} ${words}` : (label ?? words);
}

/**
 * What a design step's message shows in the conversation: what the user pressed and selected, and
 * what they said, with the chip of the screen it went to. Null for a message the design page did not send.
 */
export function designMessageText(
  text: string,
  m: MessageResolver,
): { readonly to: string; readonly about: string; readonly words: string } | null {
  const message = readDesignMessage(text);
  if (message === null) return null;
  const { to, ask, parts, answers, words } = message;
  const label = ask === null ? null : stepLabel(ask, m);
  const about = [...(label === null ? [] : [label]), ...parts].join(" · ");
  return {
    to,
    about: about === "" && words === "" ? m(msg("Finish the last step")) : about,
    words: [words, answers].filter((part) => part !== "").join("\n\n"),
  };
}

/** The choices that led here, in order. */
export const designTrail = (steps: ReadonlyArray<DesignStep>, m: MessageResolver) =>
  steps
    .flatMap((step) => {
      const text = designStepText(step, m);
      return text === null ? [] : [text];
    })
    .join(" → ");

/** The values a page's controls hold now, for the user and the next agent to read. */
export const designValues = (tweaks: ReadonlyArray<HtmlTweak>) =>
  tweaks.map(({ label, value }) => `${label} ${value}`).join(", ");

const skipOldDrafts = (m: MessageResolver) =>
  m(msg("Skip the `old/` folder beside it: those are drafts I gave up on."));

/** The message that starts the implementation. It names the file in full: any checkout can read it. */
export function designHandoffMessage(
  input: {
    readonly design: Pick<Design, "steps">;
    readonly title: string;
    readonly file: string;
    readonly contents: string;
    readonly phone: boolean;
  },
  m: MessageResolver,
): string {
  const values = designValues(readHtmlTweaks(input.contents));
  const { steps } = input.design;
  const trail = designTrail(steps, m);
  return [
    m(msg`Build this design in the project: ${{ title: input.title }}`),
    [
      m(msg`Design file: \`${{ file: input.file }}\``),
      ...(input.phone ? [m(msg("The same file has the phone layout, in its media queries."))] : []),
      ...(values === "" ? [] : [m(msg`Values I settled on: ${{ values }}`)]),
      ...(trail === "" ? [] : [m(msg`How we got there: ${{ trail }}`)]),
      ...(designProgress(steps).aside.size === 0 ? [] : [skipOldDrafts(m)]),
    ].join("\n"),
    m(
      msg(
        "Read the design file first. Use the project's own components and style variables rather than copying its CSS.",
      ),
    ),
  ].join("\n\n");
}

/** The same for a set of screens, which one agent builds so that they stay one product. */
export function designBoardHandoffMessage(
  input: {
    readonly title: string;
    readonly screens: ReadonlyArray<{
      readonly name: string;
      readonly purpose: string;
      readonly file: string;
      readonly phone: boolean;
      readonly values: string;
      readonly trail: string;
      /** Some of its drafts are set aside. */
      readonly old: boolean;
    }>;
  },
  m: MessageResolver,
): string {
  return [
    m(msg`Build these screens in the project: ${{ title: input.title }}`),
    ...input.screens.map(({ name, purpose, file, phone, values, trail, old }) =>
      [
        `- **${name}**${purpose === "" ? "" : `: ${purpose}`}`,
        m(msg`Design file: \`${{ file }}\``),
        ...(phone ? [m(msg("The same file has the phone layout, in its media queries."))] : []),
        ...(values === "" ? [] : [m(msg`Values I settled on: ${{ values }}`)]),
        ...(trail === "" ? [] : [m(msg`How we got there: ${{ trail }}`)]),
        ...(old ? [skipOldDrafts(m)] : []),
      ].join("\n  "),
    ),
    m(
      msg(
        "Read all design files first and build what they share once. Use the project's own components and style variables rather than copying their CSS.",
      ),
    ),
  ].join("\n\n");
}
