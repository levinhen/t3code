/** Prompt text naming a provider instance and model for the agent. No `@`, which the editor would turn into a file chip. */
export function formatComposerModelMention(instanceId: string, model: string): string {
  return `model:${instanceId}/${model}`;
}

export interface ComposerModelMentionOccurrence {
  readonly instanceId: string;
  readonly model: string;
  readonly source: string;
  readonly start: number;
  readonly end: number;
}

// Instance ids match ProviderInstanceId; model slugs may contain `/`, as in `opencode/anthropic/opus`.
const MODEL_MENTION_PATTERN = /(?<![^\s,(["'])model:([a-zA-Z][a-zA-Z0-9_-]*)\/([^\s,"']+)/gu;
const SENTENCE_PUNCTUATION = ".;:!?";
const CLOSING_BRACKETS: Readonly<Record<string, string>> = { ")": "(", "]": "[" };

function countOf(text: string, char: string): number {
  return text.split(char).length - 1;
}

// Slugs like `foo(bar)` or `GPT-6.1-Sol[1m]` keep balanced brackets; prose wrapping them does not.
function trimModelSlug(slug: string): string {
  let end = slug.length;
  const unmatched = new Map<string, number>();
  while (end > 0) {
    const last = slug[end - 1]!;
    if (SENTENCE_PUNCTUATION.includes(last)) {
      end -= 1;
      continue;
    }
    const opening = CLOSING_BRACKETS[last];
    if (opening === undefined) break;
    const excess = unmatched.get(last) ?? countOf(slug, last) - countOf(slug, opening);
    if (excess <= 0) break;
    unmatched.set(last, excess - 1);
    end -= 1;
  }
  return slug.slice(0, end);
}

/** Finds the `model:<instance>/<model>` references that `formatComposerModelMention` writes. */
export function collectComposerModelMentions(
  text: string,
): ReadonlyArray<ComposerModelMentionOccurrence> {
  if (!text.includes("model:")) return [];
  const occurrences: ComposerModelMentionOccurrence[] = [];
  for (const match of text.matchAll(MODEL_MENTION_PATTERN)) {
    const instanceId = match[1]!;
    const model = trimModelSlug(match[2]!);
    if (model.length === 0) continue;
    const start = match.index;
    const end = start + "model:".length + instanceId.length + 1 + model.length;
    occurrences.push({ instanceId, model, source: text.slice(start, end), start, end });
  }
  return occurrences;
}

// A composer context chip as the editor serializes it: `[label](t3-context://v1/<kind>/<id>)`.
const LEADING_CONTEXT_LINK =
  /^\[[^[\]\n]{0,512}\]\(t3-context:\/\/v1\/([a-z][a-z0-9-]{0,39})\/([a-z0-9_-]{1,128})\)/iu;

export type ComposerAddressee =
  | { readonly kind: "model"; readonly mention: ComposerModelMentionOccurrence }
  | { readonly kind: "thread"; readonly contextId: string };

/**
 * Leading model chips address new child threads and leading thread chips that `isMember`
 * accepts address that member's thread; later chips remain references. A reply's reference,
 * which the composer puts first, is skipped and stays in the body.
 */
export function leadingComposerAddressees(
  text: string,
  isMember: (contextId: string) => boolean = () => false,
) {
  const mentions = collectComposerModelMentions(text);
  const targets: ComposerAddressee[] = [];
  const seen = new Set<string>();
  let kept = "";
  let cursor = 0;
  for (;;) {
    const at = cursor + (/^\s*/u.exec(text.slice(cursor))?.[0].length ?? 0);
    const link = LEADING_CONTEXT_LINK.exec(text.slice(at));
    const mention = link === null ? mentions.find((entry) => entry.start === at) : undefined;
    const end = link !== null ? at + link[0].length : mention?.end;
    if (end === undefined || (end < text.length && !/\s/u.test(text[end]!))) break;
    if (link !== null) {
      const [source, kind, contextId] = link as unknown as [string, string, string];
      if (kind === "response") kept += `${source} `;
      else if (kind !== "thread" || !isMember(contextId)) break;
      else if (!seen.has(`thread:${contextId}`)) {
        targets.push({ kind: "thread", contextId });
        seen.add(`thread:${contextId}`);
      }
    } else if (mention !== undefined && !seen.has(mention.source)) {
      targets.push({ kind: "model", mention });
      seen.add(mention.source);
    }
    cursor = end;
  }
  return { targets, body: `${kept}${text.slice(cursor).trim()}`.trim() };
}

/** Only the leading model chips address new child threads; later chips remain references. */
export function leadingComposerModelMentions(text: string) {
  const { targets, body } = leadingComposerAddressees(text);
  return {
    targets: targets.flatMap((target) => (target.kind === "model" ? [target.mention] : [])),
    body,
  };
}
