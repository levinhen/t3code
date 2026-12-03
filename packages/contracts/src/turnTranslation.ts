import * as Schema from "effect/Schema";

/** What one agent wrote in a turn, in order: its working notes and its answer. */
export const TurnTranslationInput = Schema.Struct({
  texts: Schema.Array(Schema.String.check(Schema.isMaxLength(100_000))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(200),
  ),
  /** The reader's UI language as a BCP 47 tag, e.g. "zh" or "pt-BR". */
  targetLocale: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(35)),
});
export type TurnTranslationInput = typeof TurnTranslationInput.Type;

/** The turn translated as one Markdown document, its messages separated by rules. */
export const TurnTranslationResult = Schema.Struct({ text: Schema.String });
export type TurnTranslationResult = typeof TurnTranslationResult.Type;
