import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { SettingsSecretValue } from "./settingsSecretValue.ts";

/** Who translates a turn: the text generation model, or the machine translation services in order. */
export const TranslationEngine = Schema.Literals(["model", "machine"]);
export type TranslationEngine = typeof TranslationEngine.Type;

export const MachineTranslatorKind = Schema.Literals(["google", "azure", "deepl", "tencent"]);
export type MachineTranslatorKind = typeof MachineTranslatorKind.Type;

/** Product names, which stay untranslated. */
export const MACHINE_TRANSLATOR_NAMES: Readonly<Record<MachineTranslatorKind, string>> = {
  google: "Google Translate",
  azure: "Azure Translator",
  deepl: "DeepL",
  tencent: "Tencent Cloud TMT",
};

export const MachineTranslatorId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
export type MachineTranslatorId = typeof MachineTranslatorId.Type;

/** One machine translation account. Settings keep them in the order they are tried. */
export const MachineTranslatorConfig = Schema.Struct({
  id: MachineTranslatorId,
  kind: MachineTranslatorKind,
  label: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  /**
   * Google or Azure key, DeepL authentication key, or Tencent Cloud SecretKey.
   * This is `secretSetting` from settings.ts, which imports this module.
   */
  apiKey: SettingsSecretValue.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
    Schema.annotateKey({ settingsSecret: true }),
  ),
  /** Tencent Cloud SecretId. */
  keyId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  /** Azure resource region, or Tencent Cloud region. */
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
  /** Who wrote it: the machine translation service, or the model's name. */
  translator: Schema.optional(Schema.String),
});
export type TurnTranslationResult = typeof TurnTranslationResult.Type;
