import {
  TextGenerationError,
  type TurnTranslationInput,
  type TurnTranslationResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "./TextGeneration.ts";

export class TurnTranslation extends Context.Service<
  TurnTranslation,
  {
    readonly translate: (
      input: TurnTranslationInput,
    ) => Effect.Effect<TurnTranslationResult, TextGenerationError>;
  }
>()("t3/textGeneration/TurnTranslation") {}

const OPERATION = "translateTurn";
// About what a cheap text model translates in one reply without cutting it short.
const MAX_TURN_CHARACTERS = 60_000;

/** The English name a model reads for a UI locale; the app's "zh" is Simplified Chinese. */
export function targetLanguageName(locale: string): string {
  try {
    return (
      new Intl.DisplayNames(["en"], { type: "language" }).of(
        locale === "zh" ? "zh-Hans" : locale,
      ) ?? locale
    );
  } catch {
    return locale;
  }
}

// Transcript cleanup is the providers' plain prompt-in, text-out call; its output key keeps that name.
export function buildTurnTranslationPrompt(texts: ReadonlyArray<string>, language: string): string {
  const messages = texts
    .map((text, index) => `<message index="${index + 1}">\n${text}\n</message>`)
    .join("\n\n");
  return `Translate the messages below into ${language}. One coding agent wrote them during a single turn, in this order: notes while it worked, then its answer.

- Translate every message in full. Do not summarize, merge, reorder, add, or drop anything.
- Keep the Markdown structure. Leave code blocks, inline code, commands, file paths, URLs, identifiers, and product names exactly as written.
- Leave text that is already in ${language} as it is.
- Write the translations in order as one document, with a line holding only <next-message/> between consecutive messages.

${messages}

Return only a JSON object with a single "transcription" string containing the translated document. Do not include Markdown fences or commentary.`;
}

// The model marks message boundaries; a bare "---" it wrote under a line would make that line a heading.
const joinMessages = (translated: string) =>
  translated
    .split(/\s*<next-message\s*\/>\s*/)
    .filter((part) => part.length > 0)
    .join("\n\n---\n\n");

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const fail = (detail: string, cause?: unknown) =>
    new TextGenerationError({ operation: OPERATION, detail, cause });
  return TurnTranslation.of({
    translate: Effect.fn("TurnTranslation.translate")(function* (input) {
      const texts = input.texts.map((text) => text.trim()).filter((text) => text.length > 0);
      if (texts.length === 0) return { text: "" };
      if (texts.reduce((total, text) => total + text.length, 0) > MAX_TURN_CHARACTERS) {
        return yield* fail("This turn is too long to translate at once.");
      }
      const settings = yield* settingsService.getSettings.pipe(
        Effect.mapError((cause) => fail("Could not read the text generation model.", cause)),
      );
      // Providers run in a working directory; translating must not read a checkout.
      const cwd = yield* fileSystem
        .makeTempDirectoryScoped({ prefix: "t3-translate-" })
        .pipe(Effect.mapError((cause) => fail("Could not create a working directory.", cause)));
      const generated = yield* textGeneration.generateTranscriptionPostProcessing({
        cwd,
        prompt: buildTurnTranslationPrompt(texts, targetLanguageName(input.targetLocale)),
        modelSelection: settings.textGenerationModelSelection,
      });
      return { text: joinMessages(generated.transcription.trim()) };
    }, Effect.scoped),
  });
});

export const layer = Layer.effect(TurnTranslation, make);
