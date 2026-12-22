import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { SettingsSecretValue } from "./settingsSecretValue.ts";

/** Who translates a turn: the text generation model, or the machine translation services in order. */
export const TranslationEngine = Schema.Literals(["model", "machine"]);
export type TranslationEngine = typeof TranslationEngine.Type;

export const MachineTranslatorKind = Schema.Literals(["google", "azure"]);
export type MachineTranslatorKind = typeof MachineTranslatorKind.Type;

/** Product names, which stay untranslated. */
export const MACHINE_TRANSLATOR_NAMES: Readonly<Record<MachineTranslatorKind, string>> = {
  google: "Google Translate",
  azure: "Azure Translator",
};

export const MachineTranslatorId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
export type MachineTranslatorId = typeof MachineTranslatorId.Type;

/** One machine translation account. Settings keep them in the order they are tried. */
export const MachineTranslatorConfig = Schema.Struct({
  id: MachineTranslatorId,
  kind: MachineTranslatorKind,
  label: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  /**
   * Google or Azure key.
   * This is `secretSetting` from settings.ts, which imports this module.
   */
  apiKey: SettingsSecretValue.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
    Schema.annotateKey({ settingsSecret: true }),
  ),
  /** Azure resource region. */
  region: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
});
export type MachineTranslatorConfig = typeof MachineTranslatorConfig.Type;

export const MachineTranslatorConfigs = Schema.Array(MachineTranslatorConfig).check(
  Schema.makeFilter(
    (translators: ReadonlyArray<{ readonly id: string }>) =>
      new Set(translators.map((translator) => translator.id)).size === translators.length ||
      "Machine translator ids must be unique.",
  ),
);

/** Characters T3 Code sent with one machine translator this month, and where it stops it. */
export const MachineTranslatorUsage = Schema.Struct({
  id: MachineTranslatorId,
  used: Schema.Number,
  limit: Schema.Number,
});
export type MachineTranslatorUsage = typeof MachineTranslatorUsage.Type;

/** What one agent wrote in a turn, in order: its working notes and its answer. */
export const TurnTranslationInput = Schema.Struct({
  texts: Schema.Array(Schema.String.check(Schema.isMaxLength(100_000))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(200),
  ),
  /** The reader's UI language as a BCP 47 tag, e.g. "zh" or "pt-BR". */
  targetLocale: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(35)),
  /** Use only this machine translator, whatever the engine setting says; settings test one this way. */
  machineTranslatorId: Schema.optional(MachineTranslatorId),
});
export type TurnTranslationInput = typeof TurnTranslationInput.Type;

/** The turn translated as one Markdown document, its messages separated by rules. */
export const TurnTranslationResult = Schema.Struct({
  text: Schema.String,
  /** Each message on its own, in order, when the translator kept them apart. */
  texts: Schema.optional(Schema.Array(Schema.String)),
  /** Who wrote it: the machine translation service, or the model's name. */
  translator: Schema.optional(Schema.String),
});
export type TurnTranslationResult = typeof TurnTranslationResult.Type;

const SCRIPT_OF_LANGUAGE: Readonly<Record<string, RegExp>> = {
  zh: /\p{Script=Han}/gu,
  ja: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu,
  ko: /\p{Script=Hangul}/gu,
};

/**
 * Whether prose already reads in the language, judged by its script, so translating skips it
 * instead of spending characters on it. Only languages with a script of their own can be told
 * apart this way.
 */
export function isWrittenIn(text: string, locale: string): boolean {
  const script = SCRIPT_OF_LANGUAGE[locale.split("-")[0] ?? ""];
  if (script === undefined) return false;
  const prose = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/\S+:\/\/\S+/g, " ");
  const native = prose.match(script)?.length ?? 0;
  // One CJK character carries about as much as one Latin word.
  return native > 0 && native >= (prose.match(/\p{Script=Latin}+/gu)?.length ?? 0);
}
