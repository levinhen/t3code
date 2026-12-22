/**
 * Services translate prose, not Markdown: code, links, and URLs go out as placeholders and come back
 * into the same structure. "html" requests keep tags and skip `translate="no"` elements; "plain"
 * requests see bare tokens.
 */
export type MarkupMode = "html" | "plain";

export interface PreparedMarkdown {
  /** The prose a service translates, in order. */
  readonly units: ReadonlyArray<string>;
  /** A unit's translation with its code and links back, or undefined when it lost or repeated one. */
  readonly restore: (unit: number, translated: string) => string | undefined;
  /** The Markdown with each unit replaced by its restored translation; a missing one stays as written. */
  readonly rebuild: (restored: ReadonlyArray<string | undefined>) => string;
}

/** Markdown kept as written, or the index of a unit. */
type Part = string | number;

// Any indent: agents nest fences in list items.
const FENCE = /^\s*(`{3,}|~{3,})/;
const BLANK_OR_RULE = /^\s*$|^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const HTML_LINE = /^\s*<\/?[A-Za-z][^<>]*>\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
// Blockquote markers, then a list marker with an optional task box, then a heading marker.
const LINE_PREFIX =
  /^[ \t]*(?:>[ \t]?)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?(?:#{1,6}[ \t]+)?/;

const PROTECTED = new RegExp(
  [
    // Inline code, delimited by equal backtick runs.
    "(`+)[\\s\\S]*?[^`]\\1(?!`)",
    // Links and images, whole: agents mostly link files, whose names stay as written.
    '!?\\[[^\\]\\n]*\\]\\([^)\\s]*(?:\\s+"[^"\\n]*")?\\)',
    "!?\\[[^\\]\\n]*\\]\\[[^\\]\\n]*\\]",
    "<(?:https?|mailto):[^>\\s]+>",
    "https?:\\/\\/[^\\s<>()\\[\\]`]*[^\\s<>()\\[\\]`.,;:!?'\"]",
    "<\\/?[A-Za-z][^<>\\n]*>",
    // Text shaped like a placeholder would be read back as one.
    "[{｛]\\s*[{｛][^{}｛｝\\n]*[}｝]\\s*[}｝]",
  ].join("|"),
  "g",
);

const placeholder = (mode: MarkupMode, index: number) =>
  mode === "html" ? `<span translate="no" class="notranslate">{{${index}}}</span>` : `{{${index}}}`;

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** `**` and `~~` pairs as tags, which services keep around the words they translate. */
const pairsAsTags = (html: string, marker: string, tag: string) => {
  const count = html.split(marker).length - 1;
  if (count < 2) return html;
  let seen = 0;
  const pairs = count - (count % 2);
  return html.replaceAll(marker, (match) => {
    seen += 1;
    if (seen > pairs) return match;
    return seen % 2 === 1 ? `<${tag}>` : `</${tag}>`;
  });
};

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

const decodeEntities = (text: string) =>
  text.replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]+);/gi, (match, entity: string) => {
    if (!entity.startsWith("#")) return ENTITIES[entity.toLowerCase()] ?? match;
    const code =
      entity[1] === "x" || entity[1] === "X"
        ? Number.parseInt(entity.slice(2), 16)
        : Number.parseInt(entity.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });

const MARK = "\u0000";

function restoreUnit(
  translated: string,
  protectedSpans: ReadonlyArray<string>,
  mode: MarkupMode,
): string | undefined {
  let text = translated;
  const mark = (_match: string, index: string) => `${MARK}${index}${MARK}`;
  if (mode === "html") {
    text = text.replace(/<span\b[^>]*>\s*[{｛]\s*[{｛]\s*(\d+)\s*[}｝]\s*[}｝]\s*<\/span>/gi, mark);
  }
  text = text.replace(/[{｛]\s*[{｛]\s*(\d+)\s*[}｝]\s*[}｝]/g, mark);
  if (mode === "html") {
    text = text
      .replace(/<\/?(?:b|strong)\b[^<>]*>/gi, "**")
      .replace(/<\/?(?:s|del|strike)\b[^<>]*>/gi, "~~")
      .replace(/<\/?[A-Za-z][^<>]*>/g, "");
    text = decodeEntities(text);
  }
  const uses = protectedSpans.map(() => 0);
  text = text.replace(new RegExp(`${MARK}(\\d+)${MARK}`, "g"), (_match, index: string) => {
    const position = Number(index);
    if (position >= protectedSpans.length) return "";
    uses[position] = (uses[position] ?? 0) + 1;
    return protectedSpans[position] ?? "";
  });
  return uses.every((count) => count === 1) ? text : undefined;
}

export function prepareMarkdown(markdown: string, mode: MarkupMode): PreparedMarkdown {
  const units: string[] = [];
  const sources: string[] = [];
  const unitSpans: string[][] = [];
  const parts: Part[] = [];

  /** Queues one line's or cell's prose for translation; its surrounding whitespace stays. */
  const translatable = (text: string) => {
    const leading = /^\s*/.exec(text)?.[0] ?? "";
    const body = text.slice(leading.length).trimEnd();
    const trailing = text.slice(leading.length + body.length);
    if (leading) parts.push(leading);
    if (body) {
      const protectedSpans: string[] = [];
      let unit = "";
      let prose = "";
      let last = 0;
      for (const match of body.matchAll(PROTECTED)) {
        const between = body.slice(last, match.index);
        prose += between;
        unit += mode === "html" ? escapeHtml(between) : between;
        unit += placeholder(mode, protectedSpans.length);
        protectedSpans.push(match[0]);
        last = match.index + match[0].length;
      }
      const rest = body.slice(last);
      prose += rest;
      unit += mode === "html" ? escapeHtml(rest) : rest;
      if (mode === "html") unit = pairsAsTags(pairsAsTags(unit, "**", "b"), "~~", "s");
      if (/\p{L}/u.test(prose)) {
        parts.push(units.length);
        units.push(unit);
        sources.push(body);
        unitSpans.push(protectedSpans);
      } else {
        parts.push(body);
      }
    }
    if (trailing) parts.push(trailing);
  };

  let fence: { readonly char: string; readonly length: number } | null = null;
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  lines.forEach((line, index) => {
    if (index > 0) parts.push("\n");
    const opener = FENCE.exec(line)?.[1];
    if (fence !== null) {
      parts.push(line);
      if (opener && opener[0] === fence.char && opener.length >= fence.length) fence = null;
      return;
    }
    if (opener) {
      fence = { char: opener[0]!, length: opener.length };
      parts.push(line);
      return;
    }
    if (BLANK_OR_RULE.test(line) || TABLE_DIVIDER.test(line) || HTML_LINE.test(line)) {
      parts.push(line);
      return;
    }
    if (TABLE_ROW.test(line)) {
      splitTableCells(line).forEach((cell, cellIndex) => {
        if (cellIndex > 0) parts.push("|");
        translatable(cell);
      });
      return;
    }
    const prefix = LINE_PREFIX.exec(line)?.[0] ?? "";
    if (prefix) parts.push(prefix);
    translatable(line.slice(prefix.length));
  });

  return {
    units,
    restore: (unit, translated) => restoreUnit(translated, unitSpans[unit] ?? [], mode),
    // Services pad replies; the line's own whitespace is already in place around the unit.
    rebuild: (restored) =>
      parts
        .map((part) =>
          typeof part === "string" ? part : (restored[part]?.trim() ?? sources[part]),
        )
        .join(""),
  };
}

/** A table row's cells, splitting on pipes outside inline code and escapes. */
function splitTableCells(row: string): ReadonlyArray<string> {
  const cells: string[] = [];
  let current = "";
  let openTicks = 0;
  for (let index = 0; index < row.length; index++) {
    const char = row[index]!;
    if (char === "\\" && index + 1 < row.length) {
      current += char + row[index + 1];
      index += 1;
      continue;
    }
    if (char === "`") {
      let run = 1;
      while (row[index + run] === "`") run += 1;
      current += row.slice(index, index + run);
      index += run - 1;
      openTicks = openTicks === 0 ? run : openTicks === run ? 0 : openTicks;
      continue;
    }
    if (char === "|" && openTicks === 0) {
      cells.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current);
  return cells;
}
