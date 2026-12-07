/** Marker lines that let T3 Code find and replace its block without touching the rest of a file. */
export interface BlockMarkers {
  /** How the start line begins; the rest of it may say where the block comes from. */
  readonly start: string;
  readonly end: string;
}

/** The last complete block: a stray start marker above it is left alone. */
function findBlock(
  text: string,
  markers: BlockMarkers,
): { readonly start: number; readonly end: number } | undefined {
  const endMarker = text.indexOf(markers.end);
  if (endMarker === -1) return undefined;
  const start = text.lastIndexOf(markers.start, endMarker);
  if (start === -1) return undefined;
  return { start, end: endMarker + markers.end.length };
}

export function blockOf(text: string, markers: BlockMarkers): string | undefined {
  const block = findBlock(text, markers);
  return block === undefined ? undefined : text.slice(block.start, block.end);
}

/** `text` with `rendered` in place of its block, or appended after a blank line. */
export function replaceBlock(text: string, markers: BlockMarkers, rendered: string): string {
  const block = findBlock(text, markers);
  if (block !== undefined) {
    return text.slice(0, block.start) + rendered + text.slice(block.end);
  }
  const before = text.trimEnd();
  return before.length === 0 ? `${rendered}\n` : `${before}\n\n${rendered}\n`;
}

export function removeBlock(text: string, markers: BlockMarkers): string {
  const block = findBlock(text, markers);
  if (block === undefined) return text;
  const before = text.slice(0, block.start).replace(/\n+$/, "");
  const after = text.slice(block.end).replace(/^\n+/, "");
  const joined = before.length > 0 && after.length > 0 ? `${before}\n\n${after}` : before + after;
  return joined.length > 0 && !joined.endsWith("\n") ? `${joined}\n` : joined;
}
