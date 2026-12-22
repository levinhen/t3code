import { HTML_PICK_METHOD, HTML_PICKED_METHOD } from "../htmlPick.ts";

const host = window.parent;

function selectorOf(element) {
  const steps = [];
  for (let at = element; at !== document.body; at = at.parentElement) {
    if (!at) return "";
    const id = at.id && `#${CSS.escape(at.id)}`;
    if (id && document.querySelectorAll(id).length === 1) return [id, ...steps].join(" > ");
    const name = CSS.escape(at.localName);
    const twins = [...(at.parentElement?.children ?? [])].filter(
      ({ localName }) => localName === at.localName,
    );
    steps.unshift(twins.length > 1 ? `${name}:nth-of-type(${twins.indexOf(at) + 1})` : name);
  }
  // Empty for the body itself: that is the whole page, which needs no selecting.
  return steps.length === 0 ? "" : ["body", ...steps].join(" > ");
}

const LABELS = ["aria-label", "alt", "placeholder", "title"];

// A box around an input or an image has no text of its own, so it goes by what is in it.
const textOf = (element) =>
  (element.innerText ?? element.textContent ?? "").trim() ||
  [element, ...element.querySelectorAll(LABELS.map((name) => `[${name}]`).join())]
    .flatMap((labelled) => LABELS.map((name) => labelled.getAttribute(name)))
    .find(Boolean) ||
  "";

if (host !== window) {
  let picking = false;
  let picked = [];
  let hovered = "";
  // Rules by selector, not marks on the elements: they survive a page that renders itself again.
  const style = document.createElement("style");
  const draw = () => {
    style.textContent = [
      ...(picking ? ["*{cursor:crosshair!important}"] : []),
      ...(picking && hovered
        ? [`${hovered}{outline:2px dashed #3b82f6!important;outline-offset:-2px!important}`]
        : []),
      ...picked.map(
        (selector) =>
          `${selector}{outline:3px solid #3b82f6!important;outline-offset:-3px!important}`,
      ),
    ].join("\n");
    if (!style.isConnected) document.head.append(style);
  };
  // An icon's inner shapes mean the icon.
  const targetOf = ({ target }) => target.ownerSVGElement ?? target;

  window.addEventListener("message", ({ source, data }) => {
    if (source !== host || data?.jsonrpc !== "2.0" || data.method !== HTML_PICK_METHOD) return;
    picking = data.params?.picking === true;
    picked = data.params?.picked ?? [];
    if (picking || picked.length > 0 || style.isConnected) draw();
  });

  window.addEventListener(
    "pointerover",
    (event) => {
      if (!picking) return;
      hovered = selectorOf(targetOf(event));
      draw();
    },
    true,
  );
  document.documentElement.addEventListener("pointerleave", () => {
    hovered = "";
    if (picking) draw();
  });

  // The page must not act on a click that selects. A disabled control gets pointer events only.
  for (const type of [
    "pointerdown",
    "mousedown",
    "pointerup",
    "mouseup",
    "click",
    "dblclick",
    "auxclick",
  ]) {
    window.addEventListener(
      type,
      (event) => {
        if (!picking) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (type !== "pointerup" || event.button !== 0) return;
        const element = targetOf(event);
        const selector = selectorOf(element);
        if (!selector) return;
        host.postMessage(
          {
            jsonrpc: "2.0",
            method: HTML_PICKED_METHOD,
            params: {
              selector,
              tag: element.cloneNode(false).outerHTML.replace(/<\/[^>]*>$/, ""),
              text: textOf(element).slice(0, 1_000),
            },
          },
          "*",
        );
      },
      true,
    );
  }
}
