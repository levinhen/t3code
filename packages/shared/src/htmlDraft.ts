/** A page an agent is writing: the whole page, or new text for one part of it. */
export interface HtmlDraft {
  /** The part being replaced and what is around it; null when `text` is the whole page. */
  readonly edit: {
    readonly before: string;
    readonly replaced: string;
    readonly after: string;
  } | null;
  /** The new text, as far as it got. */
  readonly text: string;
  /** All of it arrived. */
  readonly done: boolean;
}

/** Shows a draft on the open page without reloading it (see htmlRender/filePreviewDraft.js). */
export const HTML_DRAFT_METHOD = "t3/file-preview/draft";

export interface HtmlDraftUpdate {
  readonly id: string;
  /** The page the draft started from; null replaces everything on it. */
  readonly base: string | null;
  readonly html: string;
  readonly done: boolean;
  /** A changed page keeps showing the change once it is written, instead of going back. */
  readonly stays: boolean;
}

export const htmlDraftMessage = (update: HtmlDraftUpdate) => ({
  jsonrpc: "2.0" as const,
  method: HTML_DRAFT_METHOD,
  params: update,
});

const VISIBLE_START = /<(?:body|main|header|nav|section|article|div|h1|p)\b[^>]*>/i;
const CODE_TAG = /<\/?(?:style|script)\b/i;
const TAG = /<(\/?)([a-z][\w-]*)(?:"[^"]*"|'[^']*'|[^'">])*?(\/?)>/gi;
const VOID_TAG = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;

/** A tag cut in half would show as text. */
const withoutCutTag = (html: string) => html.replace(/<[^>]*$/, "");

/** How many elements the text leaves open, less those it closes from outside, and their names. */
function openTags(html: string) {
  const open: Array<string> = [];
  let depth = 0;
  for (const [, closing, name = "", selfClosing] of html.matchAll(TAG)) {
    if (closing) {
      depth -= 1;
      open.pop();
    } else if (!selfClosing && !VOID_TAG.test(name)) {
      depth += 1;
      open.push(name);
    }
  }
  return { open, depth };
}

/** The element whose text `html` ends in, when that is code. */
function codeAt(html: string): "style" | "script" | null {
  const last = [...html.matchAll(/<(\/?)(style|script)\b/gi)].at(-1);
  return last === undefined || last[1]
    ? null
    : last[2]?.toLowerCase() === "style"
      ? "style"
      : "script";
}

/** A page as far as it was written. The browser would run a script whose end is not there yet. */
function writtenPage(text: string): string {
  const html = withoutCutTag(text);
  return codeAt(html) === "script" ? `${html}</script>` : html;
}

/** The new CSS up to where every brace it opened is closed again. */
function wholeRules(css: string): string {
  let depth = 0;
  let end = 0;
  for (const { 0: char, index } of css.matchAll(/[{};]/g)) {
    if (char === "{") depth += 1;
    else if (char === "}") depth -= 1;
    if (depth === 0) end = index + 1;
  }
  return css.slice(0, end);
}

/** The new HTML so far, followed by the part of the old it has not reached, with tags balanced. */
function overReplaced(text: string, replaced: string): string {
  const written = withoutCutTag(text);
  const old = replaced.split("\n");
  let reached = 0;
  for (const line of text.split("\n").slice(0, -1)) {
    // A bare closing tag is everywhere, so it only counts as the very next line.
    const named = /\w/.test(line) && !/^\s*<\/[\w-]+>\s*$/.test(line);
    const at = named && old.indexOf(line) === old.lastIndexOf(line) ? old.indexOf(line) : -1;
    if (at >= reached) reached = at + 1;
    else if (old[reached] === line) reached += 1;
  }
  const { open, depth } = openTags(written);
  const target = openTags(replaced).depth;
  for (let from = reached; from <= old.length; from += 1) {
    const rest = old.slice(from).join("\n");
    const surplus = depth - (target - openTags(rest).depth);
    if (surplus < 0 || surplus > open.length) continue;
    const closing = open.slice(open.length - surplus).reverse();
    return written + closing.map((name) => `</${name}>`).join("") + rest;
  }
  return replaced;
}

/**
 * The page a draft shows right now. An unfinished edit keeps what it has not replaced yet, so the
 * rest of the page stays in place; null while there is nothing to show, such as a new page of which
 * only the styles exist.
 */
export function htmlDraftPage({ edit, text, done }: HtmlDraft): string | null {
  if (edit === null) {
    if (done) return text;
    return VISIBLE_START.test(text) ? writtenPage(text) : null;
  }
  const { before, replaced, after } = edit;
  if (done) return before + text + after;
  const code = codeAt(before);
  // A script does not run until the page loads again.
  if (code === "script" || CODE_TAG.test(replaced) || CODE_TAG.test(text)) return null;
  // Later rules win, so the old ones hold until each new one is there.
  if (code === "style") return `${before}${replaced}\n${wholeRules(text)}${after}`;
  return before + overReplaced(text, replaced) + after;
}

export const htmlDraftBase = ({ edit }: HtmlDraft): string | null =>
  edit === null ? null : edit.before + edit.replaced + edit.after;
