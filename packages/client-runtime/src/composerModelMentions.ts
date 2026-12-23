import { collectComposerModelMentions } from "@t3tools/shared/composerModelMentions";
import { foldSearchText } from "@t3tools/shared/path";
import { rankModelPickerSearch, type ModelPickerSearchableModel } from "./modelSearch.ts";

const COMPOSER_MODEL_MENTION_LIMIT = 8;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Mentions can't contain spaces, so `:`, `/` and `-` split words, as in `@gpt:traex`. */
function mentionSearchQueries(query: string): ReadonlyArray<string> {
  const spaced = foldSearchText(query).replace(/[:/]+/gu, " ").trim();
  const unhyphenated = spaced.replace(/-+/gu, " ").trim();
  // One letter would fill the menu with models and push files out of it.
  if (unhyphenated.replace(/\s+/gu, "").length < 2) return [];
  return unhyphenated === spaced ? [spaced] : [spaced, unhyphenated];
}

/** Returns the models matching an `@` mention, best first. A bare `@` matches none. */
export function rankComposerModelMentions<T>(
  candidates: ReadonlyArray<T>,
  query: string,
  toSearchable: (candidate: T) => ModelPickerSearchableModel,
): T[] {
  for (const words of mentionSearchQueries(query)) {
    // Every word must start a word of the model's names. Fuzzy hits would push files out of the `@` menu.
    const tokens = words
      .split(/\s+/u)
      .map((token) => new RegExp(`(?:^|[^\\p{L}\\p{M}\\p{N}])${escapeRegExp(token)}`, "u"));
    const literal = candidates.filter((candidate) => {
      const model = toSearchable(candidate);
      const haystack = foldSearchText(
        [
          model.name,
          model.shortName,
          model.slug,
          model.subProvider,
          model.driverKind,
          model.providerDisplayName,
        ].join(" "),
      );
      return tokens.every((token) => token.test(haystack));
    });
    const ranked = rankModelPickerSearch(literal, words, toSearchable);
    if (ranked.length > 0) return ranked.slice(0, COMPOSER_MODEL_MENTION_LIMIT);
  }
  return [];
}

export {
  addresseesBesides,
  collectComposerModelMentions,
  formatComposerModelMention,
  leadingComposerAddressees,
  leadingComposerModelMentions,
  type ComposerModelMentionOccurrence,
} from "@t3tools/shared/composerModelMentions";

/** Writes each model mention as its label, for one-line plain text; an unknown model stays raw. */
export function composerModelMentionsToPlainText(
  text: string,
  labelFor: (source: string) => string | undefined,
): string {
  let result = "";
  let cursor = 0;
  for (const mention of collectComposerModelMentions(text)) {
    const label = labelFor(mention.source);
    if (label === undefined) continue;
    result += text.slice(cursor, mention.start) + label;
    cursor = mention.end;
  }
  return result + text.slice(cursor);
}
