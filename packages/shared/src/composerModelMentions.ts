/**
 * Prompt text naming a provider instance and model for the agent. No `@`, which the editor would
 * turn into a file chip. `fresh` asks for one without the thread's earlier conversation with it.
 */
export function formatComposerModelMention(
  instanceId: string,
  model: string,
  fresh = false,
): string {
  return `${fresh ? "new-" : ""}model:${instanceId}/${model}`;
}

export interface ComposerModelMentionOccurrence {
  readonly instanceId: string;
  readonly model: string;
  readonly fresh: boolean;
  readonly source: string;
  readonly start: number;
  readonly end: number;
}

// Instance ids match ProviderInstanceId; model slugs may contain `/`, as in `opencode/anthropic/opus`.
const INSTANCE_ID = "([a-zA-Z][a-zA-Z0-9_-]*)";
// A curly quote that opens a mention ends it too, as a straight one does. Elsewhere it may belong to a custom slug.
const MODEL_MENTION_PATTERN = new RegExp(
  `(?<![^\\s,，、。！？；：和跟与(（「【["'])(new-)?model:${INSTANCE_ID}\\/([^\\s,，、。！？；：）」】"']+)` +
    `|(?<=“)(new-)?model:${INSTANCE_ID}\\/([^\\s,，、。！？；：）」】"'”]+)` +
    `|(?<=‘)(new-)?model:${INSTANCE_ID}\\/([^\\s,，、。！？；：）」】"'’]+)`,
  "gu",
);
// What may stand between two leading mentions, as in `@Neon、@GPT` or `@Neon and @GPT`.
const ADDRESSEE_SEPARATOR = /^\s*(?:[,，、&]|和|跟|与|and(?=\s))\s*/iu;
const SENTENCE_PUNCTUATION = ".;:!?";
const CLOSING_BRACKETS: Readonly<Record<string, string>> = { ")": "(", "]": "[" };

// Slugs like `foo(bar)` or `GPT-6.1-Sol[1m]` keep balanced brackets; prose wrapping them does not.
function trimModelSlug(slug: string): string {
  let end = slug.length;
  const open: string[] = [];
  for (let index = 0; index < end; index += 1) {
    const char = slug[index]!;
    const opening = CLOSING_BRACKETS[char];
    if (char === "(" || char === "[") open.push(char);
    else if (opening !== undefined && open.pop() !== opening) end = index;
  }
  while (end > 0 && SENTENCE_PUNCTUATION.includes(slug[end - 1]!)) end -= 1;
  return slug.slice(0, end);
}

/** Finds the `model:<instance>/<model>` references that `formatComposerModelMention` writes. */
export function collectComposerModelMentions(
  text: string,
): ReadonlyArray<ComposerModelMentionOccurrence> {
  if (!text.includes("model:")) return [];
  const occurrences: ComposerModelMentionOccurrence[] = [];
  for (const match of text.matchAll(MODEL_MENTION_PATTERN)) {
    const fresh = (match[1] ?? match[4] ?? match[7]) !== undefined;
    const instanceId = (match[2] ?? match[5] ?? match[8])!;
    const model = trimModelSlug((match[3] ?? match[6] ?? match[9])!);
    if (model.length === 0) continue;
    const start = match.index;
    const end = start + formatComposerModelMention(instanceId, model, fresh).length;
    occurrences.push({ instanceId, model, fresh, source: text.slice(start, end), start, end });
  }
  return occurrences;
}

// A composer context chip as the editor serializes it: `[label](t3-context://v1/<kind>/<id>)`.
const LEADING_CONTEXT_LINK =
  /^\[[^[\]\n]{0,512}\]\(t3-context:\/\/v1\/([a-z][a-z0-9-]{0,39})\/([a-z0-9_-]{1,128})\)/iu;

export type ComposerAddressee =
  | { readonly kind: "model"; readonly mention: ComposerModelMentionOccurrence }
  | { readonly kind: "thread"; readonly contextId: string; readonly source: string };

/**
 * Leading model chips address those models and leading thread chips that `isMember` accepts
 * address that member's thread; later chips remain references. A reply's reference, which the
 * composer puts first, is skipped and stays in the body.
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
  const addresseeAt = (at: number) => {
    const link = LEADING_CONTEXT_LINK.exec(text.slice(at));
    const mention = link === null ? mentions.find((entry) => entry.start === at) : undefined;
    return { link, mention, end: link !== null ? at + link[0].length : mention?.end };
  };
  for (;;) {
    const rest = text.slice(cursor);
    const at = cursor + (/^\s*/u.exec(rest)?.[0].length ?? 0);
    const separator = targets.length === 0 ? null : ADDRESSEE_SEPARATOR.exec(rest);
    const direct = addresseeAt(at);
    const { link, mention, end } =
      direct.end === undefined && separator !== null
        ? addresseeAt(cursor + separator[0].length)
        : direct;
    if (end === undefined || (end < text.length && !/[\s，、：]/u.test(text[end]!))) break;
    if (link !== null) {
      const [source, kind, contextId] = link as unknown as [string, string, string];
      if (kind === "response") kept += `${source} `;
      else if (kind !== "thread" || !isMember(contextId)) break;
      else if (!seen.has(`thread:${contextId}`)) {
        targets.push({ kind: "thread", contextId, source });
        seen.add(`thread:${contextId}`);
      }
    } else if (mention !== undefined && !seen.has(mention.source)) {
      targets.push({ kind: "model", mention });
      seen.add(mention.source);
    }
    cursor = end;
  }
  const body = text.slice(cursor).trim();
  // `@Neon，看一下` addresses Neon; the comma belongs to the name, not to the request.
  return {
    targets,
    /** Where the last name ends. */
    end: cursor,
    body: `${kept}${targets.length === 0 ? body : body.replace(/^[,，、:：]\s*/u, "")}`.trim(),
  };
}

/** The addressees that are not the thread's own agent; asking for a new one of its model counts. */
export function addresseesBesides(
  host: { readonly instanceId: string; readonly model: string },
  targets: ReadonlyArray<ComposerAddressee>,
) {
  return targets.filter(
    (target) =>
      target.kind === "thread" ||
      target.mention.fresh ||
      target.mention.instanceId !== host.instanceId ||
      target.mention.model !== host.model,
  );
}

/** Only the leading model chips are addressed; later chips remain references. */
export function leadingComposerModelMentions(text: string) {
  const { targets, body } = leadingComposerAddressees(text);
  return {
    targets: targets.flatMap((target) => (target.kind === "model" ? [target.mention] : [])),
    body,
  };
}
