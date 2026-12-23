import { HTML_DRAFT_METHOD } from "../htmlDraft.ts";
import { containedScrollIntoView } from "./scrollIntoView.js";

const host = window.parent;
const parse = (html) => new DOMParser().parseFromString(html, "text/html");

/** What the draft on screen came from, and the page it showed last, as written. */
let draft = { id: undefined, page: null };
let touched = null;
let following = true;
/** Where the page was before the draft moved it; a new page is read from its top. */
let start = 0;

function insert(parent, node, before) {
  // A parsed copy's scripts never run; the saved page's do, when it loads.
  const added = document.importNode(node, true);
  parent.insertBefore(added, before);
  touched = added;
  if (added.nodeType === 1 && !matchMedia("(prefers-reduced-motion: reduce)").matches)
    added.animate({ opacity: [0, 1] }, { duration: 250, easing: "ease-out" });
}

/**
 * Applies to the open page what changed between two versions of its source. Everything the change
 * does not name stays as it is on screen, including what the page's scripts made of it.
 */
function patch(live, from, to) {
  if (from.isEqualNode(to)) return;
  if (live.nodeType !== 1) {
    live.data = to.data;
    touched = live;
    return;
  }
  for (const { name } of from.attributes) if (!to.hasAttribute(name)) live.removeAttribute(name);
  for (const { name, value } of to.attributes)
    if (from.getAttribute(name) !== value) live.setAttribute(name, value);
  const old = [...from.childNodes];
  const next = [...to.childNodes];
  const shown = [...live.childNodes];
  if (old.some((node, index) => shown[index]?.nodeName !== node.nodeName)) {
    // The page's scripts rearranged these, so there is no telling which is which.
    live.replaceChildren();
    for (const node of next) insert(live, node, null);
    return;
  }
  let start = 0;
  while (start < old.length && start < next.length && old[start].isEqualNode(next[start])) start++;
  let end = 0;
  while (
    end < Math.min(old.length, next.length) - start &&
    old[old.length - 1 - end].isEqualNode(next[next.length - 1 - end])
  )
    end++;
  const after = shown[old.length - end] ?? null;
  for (let index = start; index < Math.max(old.length, next.length) - end; index++) {
    const was = index < old.length - end ? old[index] : undefined;
    const now = index < next.length - end ? next[index] : undefined;
    if (was && was.nodeName === now?.nodeName) {
      patch(shown[index], was, now);
      continue;
    }
    if (now) insert(live, now, was ? shown[index] : after);
    if (was) shown[index].remove();
  }
}

function follow() {
  const element = touched?.nodeType === 1 ? touched : touched?.parentElement;
  if (!following || !element?.isConnected || !document.body.contains(element)) return;
  const { top, bottom } = element.getBoundingClientRect();
  if (bottom > innerHeight || top < 0)
    // Not smooth: a scroll still running when the draft ends would win over the return to the top.
    containedScrollIntoView.call(element, {
      block: bottom > innerHeight ? "end" : "start",
      behavior: "instant",
    });
}

if (host !== window) {
  for (const type of ["wheel", "touchmove", "pointerdown", "keydown"])
    window.addEventListener(type, () => (following = false), { passive: true, capture: true });

  window.addEventListener("message", ({ source, data }) => {
    if (source !== host || data?.jsonrpc !== "2.0" || data.method !== HTML_DRAFT_METHOD) return;
    const { id, base, html, done, stays } = data.params ?? {};
    if (typeof id !== "string" || typeof html !== "string") return;
    if (draft.id !== id) {
      // A finished draft that this page never showed is already part of it.
      if (done) return;
      draft = { id, page: parse(base ?? "") };
      following = true;
      start = base === null ? 0 : scrollY;
      if (base === null) {
        document.head.replaceChildren();
        document.body.replaceChildren();
        for (const element of [document.documentElement, document.body])
          for (const name of element.getAttributeNames()) element.removeAttribute(name);
      }
    }
    const next = parse(html);
    touched = null;
    patch(document.documentElement, draft.page.documentElement, next.documentElement);
    draft.page = next;
    if (!done) follow();
    // The saved page takes over this position.
    else if (following && (base === null || !stays))
      scrollTo({ left: 0, top: start, behavior: "instant" });
  });
}
