import {
  type MachineTranslatorConfig,
  TextGenerationError,
  type TurnTranslationInput,
  type TurnTranslationResult,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { FetchHttpClient, HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";

import * as SecretResolverLayer from "../secrets/SecretResolver.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../serverSettings.ts";
import { prepareMarkdown } from "./machineTranslationMarkdown.ts";
import {
  MACHINE_TRANSLATOR_DRIVERS,
  type MachineTranslatorDriver,
  MachineTranslatorRequestError,
} from "./machineTranslators.ts";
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

const MESSAGE_SEPARATOR = "\n\n---\n\n";

// The model marks message boundaries; a bare "---" it wrote under a line would make that line a heading.
const joinMessages = (translated: string) =>
  translated
    .split(/\s*<next-message\s*\/>\s*/)
    .filter((part) => part.length > 0)
    .join(MESSAGE_SEPARATOR);

/** Groups texts into requests a service accepts, keeping their order. */
const batches = (texts: ReadonlyArray<string>, driver: MachineTranslatorDriver) => {
  const groups: string[][] = [];
  let characters = 0;
  for (const text of texts) {
    const current = groups.at(-1);
    if (
      current === undefined ||
      current.length >= driver.maxTexts ||
      characters + text.length > driver.maxCharacters
    ) {
      groups.push([text]);
      characters = text.length;
    } else {
      current.push(text);
      characters += text.length;
    }
  }
  return groups;
};

/** One service translates every message of the turn, or fails as a whole. */
const translateWith = Effect.fn("TurnTranslation.translateWith")(function* (
  secrets: SecretResolver.SecretResolver["Service"],
  config: MachineTranslatorConfig,
  label: string,
  texts: ReadonlyArray<string>,
  targetLocale: string,
) {
  const driver = MACHINE_TRANSLATOR_DRIVERS[config.kind];
  const apiKey = yield* requireSettingsSecret(secrets, config.apiKey).pipe(
    Effect.mapError((cause) => new MachineTranslatorRequestError({ detail: cause.message, cause })),
  );
  if (!apiKey) {
    return yield* new MachineTranslatorRequestError({ detail: `${label} has no key.` });
  }
  const account = { apiKey, keyId: config.keyId, region: config.region, label };
  const prepared = texts.map((text) => prepareMarkdown(text, driver.markup));
  const units = prepared.flatMap((message) => message.units);
  const translated: string[] = [];
  for (const batch of batches(units, driver)) {
    translated.push(...(yield* driver.translate(account, batch, targetLocale)));
  }
  let offset = 0;
  const messages: string[] = [];
  for (const message of prepared) {
    const rebuilt = message.rebuild(translated.slice(offset, offset + message.units.length));
    offset += message.units.length;
    if (rebuilt === undefined) {
      return yield* new MachineTranslatorRequestError({
        detail: `${label} dropped code or links from its translation.`,
      });
    }
    messages.push(rebuilt);
  }
  return messages.join(MESSAGE_SEPARATOR);
});

export const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const secrets = yield* SecretResolver.SecretResolver;
  const http = yield* HttpClient.HttpClient;
  const fail = (detail: string, cause?: unknown) =>
    new TextGenerationError({ operation: OPERATION, detail, cause });

  /** Tries each service in order and returns the first complete translation. */
  const translateWithMachines = Effect.fn("TurnTranslation.translateWithMachines")(function* (
    pool: ReadonlyArray<MachineTranslatorConfig>,
    texts: ReadonlyArray<string>,
    targetLocale: string,
  ) {
    const failures: string[] = [];
    for (const config of pool) {
      const label = config.label ?? MACHINE_TRANSLATOR_DRIVERS[config.kind].name;
      const result = yield* Effect.result(
        translateWith(secrets, config, label, texts, targetLocale).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        ),
      );
      if (Result.isSuccess(result)) return { text: result.success, translator: label };
      failures.push(result.failure.detail);
    }
    return yield* fail(failures.join(" "));
  });
  return TurnTranslation.of({
    translate: Effect.fn("TurnTranslation.translate")(function* (input) {
      const texts = input.texts.map((text) => text.trim()).filter((text) => text.length > 0);
      if (texts.length === 0) return { text: "" };
      if (texts.reduce((total, text) => total + text.length, 0) > MAX_TURN_CHARACTERS) {
        return yield* fail("This turn is too long to translate at once.");
      }
      const settings = yield* settingsService.getSettings.pipe(
        Effect.mapError((cause) => fail("Could not read the translation settings.", cause)),
      );
      if (input.machineTranslatorId !== undefined) {
        const chosen = settings.machineTranslators.filter(
          (translator) => translator.id === input.machineTranslatorId,
        );
        if (chosen.length === 0) return yield* fail("This translation service was removed.");
        return yield* translateWithMachines(chosen, texts, input.targetLocale);
      }
      if (settings.translationEngine === "machine") {
        const pool = settings.machineTranslators.filter((translator) => translator.enabled);
        if (pool.length === 0) {
          return yield* fail(
            "No machine translation service is on. Add one in Settings → Providers, or translate with the text generation model.",
          );
        }
        return yield* translateWithMachines(pool, texts, input.targetLocale);
      }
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

export const layer = Layer.effect(TurnTranslation, make).pipe(
  Layer.provide([SecretResolverLayer.layer, FetchHttpClient.layer]),
);
