/** An element the user selected in an HTML file's preview, in the page's own words. */
export interface HtmlPick {
  /** Finds it in the rendered page. */
  readonly selector: string;
  /** Its opening tag. */
  readonly tag: string;
  /** What it says; empty for one without text. */
  readonly text: string;
}

export interface HtmlPickState {
  /** Clicks select elements instead of working the page. */
  readonly picking: boolean;
  /** Selectors of the elements to outline. */
  readonly picked: ReadonlyArray<string>;
}

/** Tells the open page what to outline and whether clicks select (see htmlRender/filePreviewPick.js). */
export const HTML_PICK_METHOD = "t3/file-preview/pick";
/** The page's answer: the element that was clicked. */
export const HTML_PICKED_METHOD = "t3/notifications/file-preview-picked";

export const htmlPickMessage = ({ picking, picked }: HtmlPickState) => ({
  jsonrpc: "2.0" as const,
  method: HTML_PICK_METHOD,
  params: { picking, picked },
});

const line = (value: unknown, max: number) =>
  typeof value === "string"
    ? [...value.replace(/\s+/g, " ").trim()].slice(0, max).join("")
    : undefined;

/** Any script in the page can post this, so its size is bounded here. */
export function readHtmlPick(data: unknown): HtmlPick | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || method !== HTML_PICKED_METHOD) return undefined;
  if (typeof params !== "object" || params === null) return undefined;
  const { selector, tag, text } = params as Record<string, unknown>;
  // A selector cut short would name another element.
  const path = typeof selector === "string" && selector.length <= 2_000 ? selector : "";
  const opening = line(tag, 200);
  return path === "" || !opening
    ? undefined
    : { selector: path, tag: opening, text: line(text, 120) ?? "" };
}

/** What to call it: its text, or its tag when it has none. */
export const htmlPickName = ({ text, tag }: HtmlPick) => text || tag;
