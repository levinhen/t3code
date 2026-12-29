import { TextGenerationError } from "@t3tools/contracts/git";
import { isWrittenIn, type MachineTranslatorConfig, type MachineTranslatorUsage, type TurnTranslationInput, type TurnTranslationResult } from "@t3tools/contracts/turnTranslation";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { formatModelSlugName } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { FetchHttpClient, HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as SecretResolverLayer from "../secrets/SecretResolver.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../serverSettings.ts";
import { type MarkupMode, prepareMarkdown } from "./machineTranslationMarkdown.ts";
import { makeUsageLedger, type UsageLedger } from "./machineTranslationUsage.ts";
import {
  MACHINE_TRANSLATOR_DRIVERS,
  type MachineTranslatorAccount,
  type MachineTranslatorDriver,
  MachineTranslatorRequestError,
} from "./machineTranslators.ts";
import * as TextGeneration from "./TextGeneration.ts";
import { makeTranslationCache } from "./translationCache.ts";

export class TurnTranslation extends Context.Service<
  TurnTranslation,
  {
    readonly translate: (
      input: TurnTranslationInput,
    ) => Effect.Effect<TurnTranslationResult, TextGenerationError>;
    /** Each machine translator's characters this month and where T3 Code stops it. */
    readonly usage: Effect.Effect<ReadonlyArray<MachineTranslatorUsage>, TextGenerationError>;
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
const USAGE_FILE = "machine-translation-usage.json";
const CACHE_DIRECTORY = "translation-cache";
// Threads that translate each message as it lands send many at once; a model engine runs a CLI each.
const CONCURRENT_TRANSLATIONS = 2;

const characterCount = (texts: ReadonlyArray<string>) =>
  texts.reduce((total, text) => total + text.length, 0);

// The model marks message boundaries; a bare "---" it wrote under a line would make that line a heading.
const splitMessages = (translated: string) =>
  translated.split(/\s*<next-message\s*\/>\s*/).filter((part) => part.length > 0);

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

const readAccount = Effect.fn("TurnTranslation.readAccount")(function* (
  secrets: SecretResolver.SecretResolver["Service"],
  config: MachineTranslatorConfig,
) {
  const label = config.label ?? MACHINE_TRANSLATOR_DRIVERS[config.kind].name;
  const apiKey = yield* requireSettingsSecret(secrets, config.apiKey).pipe(
    Effect.mapError((cause) => new MachineTranslatorRequestError({ detail: cause.message, cause })),
  );
  if (!apiKey) {
    return yield* new MachineTranslatorRequestError({ detail: `${label} has no key.` });
  }
  return { apiKey, region: config.region, label };
});

/** One service translates the turn or fails as a whole; a line it garbles twice stays as written. */
const translateWith = Effect.fn("TurnTranslation.translateWith")(function* (
  ledger: UsageLedger,
  config: MachineTranslatorConfig,
  account: MachineTranslatorAccount,
  texts: ReadonlyArray<string>,
  targetLocale: string,
) {
  const driver = MACHINE_TRANSLATOR_DRIVERS[config.kind];
  const send = (units: ReadonlyArray<string>, markup: MarkupMode) =>
    Effect.forEach(batches(units, driver), (batch) =>
      ledger
        .reserve(config.kind, account, characterCount(batch))
        .pipe(Effect.andThen(driver.translate(account, batch, targetLocale, markup))),
    ).pipe(Effect.map((replies) => replies.flat()));
  // Text already in the language would be billed and come back the same.
  const messages = texts.flatMap((text, index) =>
    isWrittenIn(text, targetLocale)
      ? []
      : [
          {
            index,
            html: prepareMarkdown(text, "html"),
            plain: prepareMarkdown(text, "plain"),
            restored: new Array<string | undefined>(),
          },
        ],
  );
  const lines = messages.flatMap((message) =>
    message.html.units.map((unit, position) => ({ message, position, unit })),
  );
  const units = lines.map((line) => line.unit);
  // A turn the free allowance can't finish sends nothing, rather than paying for half of it.
  yield* ledger.check(config.kind, account, characterCount(units));
  const replies = yield* send(units, "html");
  lines.forEach(({ message, position }, line) => {
    message.restored[position] = message.html.restore(position, replies[line] ?? "");
  });
  // Services sometimes drop or repeat a protected tag; bare tokens often survive where it didn't.
  const garbled = lines.filter(({ message, position }) => message.restored[position] === undefined);
  if (garbled.length > 0) {
    const retried = yield* send(
      garbled.map(({ message, position }) => message.plain.units[position] ?? ""),
      "plain",
    ).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    garbled.forEach(({ message, position }, line) => {
      const reply = retried[line];
      if (reply !== undefined) message.restored[position] = message.plain.restore(position, reply);
    });
    const kept = garbled.filter(
      ({ message, position }) => message.restored[position] === undefined,
    ).length;
    if (kept > 0) {
      yield* Effect.logWarning(
        `${account.label} lost code or links in ${kept} of ${units.length} lines; they stay as written.`,
      );
    }
  }
  const translated = [...texts];
  for (const message of messages) {
    translated[message.index] = message.html.rebuild(message.restored);
  }
  return translated;
});

export const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const ledger = yield* makeUsageLedger(path.join(stateDir, USAGE_FILE));
  const cache = yield* makeTranslationCache(path.join(stateDir, CACHE_DIRECTORY));
  yield* Effect.forkScoped(cache.prune);
  const slots = yield* Semaphore.make(CONCURRENT_TRANSLATIONS);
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
      const result = yield* Effect.result(
        readAccount(secrets, config).pipe(
          Effect.flatMap((account) =>
            translateWith(ledger, config, account, texts, targetLocale).pipe(
              Effect.map((messages) => ({
                text: messages.join(MESSAGE_SEPARATOR),
                texts: messages,
                translator: account.label,
              })),
            ),
          ),
          Effect.provideService(HttpClient.HttpClient, http),
        ),
      );
      if (Result.isSuccess(result)) return result.success;
      failures.push(result.failure.detail);
    }
    return yield* fail(failures.join(" "));
  });
  const readSettings = settingsService.getSettings.pipe(
    Effect.mapError((cause) => fail("Could not read the translation settings.", cause)),
  );
  const translateWithEngine = Effect.fn("TurnTranslation.translateWithEngine")(function* (
    settings: Effect.Success<typeof readSettings>,
    texts: ReadonlyArray<string>,
    targetLocale: string,
  ) {
    if (settings.translationEngine === "machine") {
      const pool = settings.machineTranslators.filter((translator) => translator.enabled);
      if (pool.length === 0) {
        return yield* fail(
          "No machine translation service is on. Add one in Settings → Providers, or translate with the text generation model.",
        );
      }
      return yield* translateWithMachines(pool, texts, targetLocale);
    }
    // Providers run in a working directory; translating must not read a checkout.
    const cwd = yield* fileSystem
      .makeTempDirectoryScoped({ prefix: "t3-translate-" })
      .pipe(Effect.mapError((cause) => fail("Could not create a working directory.", cause)));
    const generated = yield* textGeneration.generateTranscriptionPostProcessing({
      cwd,
      prompt: buildTurnTranslationPrompt(texts, targetLanguageName(targetLocale)),
      modelSelection: settings.textGenerationModelSelection,
    });
    const messages = splitMessages(generated.transcription.trim());
    return {
      text: messages.join(MESSAGE_SEPARATOR),
      ...(messages.length === texts.length ? { texts: messages } : {}),
      translator: formatModelSlugName(
        (generated.modelSelection ?? settings.textGenerationModelSelection).model,
      ),
    };
  }, Effect.scoped);
  return TurnTranslation.of({
    usage: Effect.gen(function* () {
      const settings = yield* readSettings;
      const usages = yield* Effect.forEach(settings.machineTranslators, (config) =>
        readAccount(secrets, config).pipe(
          Effect.flatMap((account) => ledger.usage(config.kind, account)),
          Effect.map((usage) => [{ id: config.id, ...usage }]),
          // Without a readable key or usage file it sends nothing, and translating says why.
          Effect.orElseSucceed(() => []),
        ),
      );
      return usages.flat();
    }),
    translate: Effect.fn("TurnTranslation.translate")(function* (input) {
      const texts = input.texts.map((text) => text.trim()).filter((text) => text.length > 0);
      if (texts.length === 0) return { text: "", texts: [] };
      if (characterCount(texts) > MAX_TURN_CHARACTERS) {
        return yield* fail("This turn is too long to translate at once.");
      }
      const settings = yield* readSettings;
      if (input.machineTranslatorId !== undefined) {
        const chosen = settings.machineTranslators.filter(
          (translator) => translator.id === input.machineTranslatorId,
        );
        if (chosen.length === 0) return yield* fail("This translation service was removed.");
        return yield* translateWithMachines(chosen, texts, input.targetLocale);
      }
      const key = [settings.translationEngine, input.targetLocale, texts];
      const cached = yield* cache.read(key);
      if (Option.isSome(cached)) return cached.value;
      return yield* slots.withPermits(1)(
        Effect.gen(function* () {
          // The same text may have finished translating while this request waited.
          const settled = yield* cache.read(key);
          if (Option.isSome(settled)) return settled.value;
          const result = yield* translateWithEngine(settings, texts, input.targetLocale);
          // A model that merged messages can't be paired with them; asking again tries again.
          if (result.texts !== undefined) yield* cache.write(key, result);
          return result;
        }),
      );
    }),
  });
});

export const layer = Layer.effect(TurnTranslation, make).pipe(
  Layer.provide([SecretResolverLayer.layer, FetchHttpClient.layer]),
);
