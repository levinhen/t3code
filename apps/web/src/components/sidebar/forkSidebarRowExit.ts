export type SidebarRowExitKind = "delete" | "settle";

// Covers the server round trip. A row that never leaves (Settle into an open shelf)
// must not lend its exit to an unrelated removal later.
const INTENT_TTL_MS = 8_000;
const intents = new Map<string, { readonly kind: SidebarRowExitKind; readonly at: number }>();

/** The row's next removal from the sidebar list plays this action's exit. */
export function markSidebarRowExit(threadKey: string, kind: SidebarRowExitKind) {
  intents.set(threadKey, { kind, at: performance.now() });
}

export function clearSidebarRowExit(threadKey: string) {
  intents.delete(threadKey);
}

function takeExitKind(node: HTMLElement) {
  const threadKey = node.dataset.threadItem;
  if (threadKey === undefined) return null;
  const intent = intents.get(threadKey);
  if (intent === undefined) return null;
  intents.delete(threadKey);
  return performance.now() - intent.at < INTENT_TTL_MS ? intent.kind : null;
}

// Rows below slide up over the clone, so it has to clear out early.
const exitTiming = { duration: 180, easing: "ease-out" };

/** Animates a removed row's clone for Delete or Settle; null leaves the list's own fade. */
export function playSidebarRowExit(
  node: HTMLElement,
  clone: HTMLElement,
  from: { readonly opacity: number; readonly travel: number },
): Animation | null {
  const kind = takeExitKind(node);
  if (kind === null) return null;
  if (kind === "delete") {
    const surface = clone.querySelector<HTMLElement>("[data-sidebar-row]");
    if (surface) {
      surface.style.backgroundColor = "color-mix(in srgb, var(--destructive) 14%, transparent)";
    }
    return clone.animate(
      [
        { opacity: from.opacity, transform: "translate(0px, 0px)" },
        { opacity: 0, transform: `translate(-24px, ${from.travel}px)` },
      ],
      exitTiming,
    );
  }
  const count = clone.parentElement?.querySelector<HTMLElement>(
    '[data-sidebar-row="shelf:settled"] [data-shelf-count]',
  );
  // A sweep settles several rows in one pass; the count bumps once.
  if (count && count.getAnimations().length === 0) {
    count.animate(
      [
        { transform: "scale(1)" },
        { transform: "scale(1.3)", color: "var(--sidebar-foreground)", offset: 0.35 },
        { transform: "scale(1)" },
      ],
      { duration: 320, delay: 140, easing: "ease-out" },
    );
  }
  return clone.animate(
    [
      { opacity: from.opacity, transform: "translateY(0px) scale(1)" },
      { opacity: 0, transform: `translateY(${from.travel + 12}px) scale(0.97)` },
    ],
    exitTiming,
  );
}
