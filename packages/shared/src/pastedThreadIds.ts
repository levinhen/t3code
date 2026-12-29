import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { codeRanges } from "./composerContextReferences.ts";
import { formatThreadLink } from "./threadLinks.ts";

const ID_RUN = /[A-Za-z0-9:%._-]{8,}/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Part of a path, URL, query, mention or link destination.
const ATTACHED_BEFORE = /[/\\=#?&@]$|\]\($/;

/**
 * Finds a thread by an id the user pasted: the whole id from Copy thread ID, or the bare session
 * UUID of an imported thread.
 */
export function findThreadById<Shell extends { readonly id: string }>(
  shells: ReadonlyArray<Shell>,
  id: string,
): Shell | undefined {
  return (
    shells.find((shell) => shell.id === id) ??
    (UUID.test(id) ? shells.find((shell) => shell.id.endsWith(`:${id}`)) : undefined)
  );
}

/** Turns thread ids pasted as plain text into thread links, which the paste then makes chips. */
export function linkPastedThreadIds(
  text: string,
  find: (id: string) => ScopedThreadRef | undefined,
): string {
  let code: ReadonlyArray<{ start: number; end: number }> | null = null;
  let result = "";
  let cursor = 0;
  for (const match of text.matchAll(ID_RUN)) {
    const id = match[0].replace(/[.:_-]+$/, "");
    const start = match.index;
    const end = start + id.length;
    if (ATTACHED_BEFORE.test(text.slice(Math.max(0, start - 2), start))) continue;
    if (text[end] === "/" || !/\d/.test(id)) continue;
    const ref = find(id);
    if (!ref) continue;
    code ??= codeRanges(text, "inline");
    if (code.some((range) => range.start <= start && end <= range.end)) continue;
    result += text.slice(cursor, start) + formatThreadLink(ref);
    cursor = end;
  }
  return cursor === 0 ? text : result + text.slice(cursor);
}
