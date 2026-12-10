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

/** Whether a Delete or Settle is still waiting for its row to leave. */
export function hasSidebarRowExit() {
  const now = performance.now();
  for (const intent of intents.values()) {
    if (now - intent.at < INTENT_TTL_MS) return true;
  }
  return false;
}

function takeExitKind(node: HTMLElement) {
  const threadKey = node.dataset.threadItem;
  if (threadKey === undefined) return null;
  const intent = intents.get(threadKey);
  if (intent === undefined) return null;
  intents.delete(threadKey);
  return performance.now() - intent.at < INTENT_TTL_MS ? intent.kind : null;
}

const exitTiming = { duration: 300, easing: "ease-in-out" };
// The exit plays in the row's own slot: rows below hold this long, then close the gap.
const EXIT_HOLD_MS = 240;
let holdUntil = 0;

/** Rows that move while an exit holds its slot wait for it before closing the gap. */
export function sidebarRowMoveTiming(timing: KeyframeAnimationOptions): KeyframeAnimationOptions {
  const delay = holdUntil - performance.now();
  return delay > 0 ? { ...timing, delay, fill: "backwards" } : timing;
}

function tint(clone: HTMLElement, color: string) {
  const surface = clone.querySelector<HTMLElement>("[data-sidebar-row]");
  if (surface) surface.style.backgroundColor = `color-mix(in srgb, ${color} 20%, transparent)`;
}

/** Animates a removed row's clone for Delete or Settle; null leaves the list's own fade. */
export function playSidebarRowExit(
  node: HTMLElement,
  clone: HTMLElement,
  from: { readonly opacity: number },
): Animation | null {
  const kind = takeExitKind(node);
  if (kind === null) return null;
  holdUntil = performance.now() + EXIT_HOLD_MS;
  if (kind === "delete") {
    tint(clone, "var(--destructive)");
    return clone.animate(
      [
        { opacity: from.opacity, transform: "translateX(0px)" },
        { opacity: from.opacity * 0.85, transform: "translateX(-10px)", offset: 0.4 },
        { opacity: 0, transform: "translateX(-56px)" },
      ],
      exitTiming,
    );
  }
  tint(clone, "var(--success)");
  const group = clone.closest("[data-task-group]");
  // A task group's own Settled fold, or the main list's Settled shelf.
  const count = group
    ? group.querySelector<HTMLElement>('[data-sidebar-row$=":settled"] [data-shelf-count]')
    : clone.parentElement?.querySelector<HTMLElement>(
        '[data-sidebar-row="shelf:settled"] [data-shelf-count]',
      );
  // A sweep settles several rows in one pass; the count bumps once.
  if (count && count.getAnimations().length === 0) {
    count.animate(
      [
        { transform: "scale(1)" },
        { transform: "scale(1.4)", color: "var(--success)", offset: 0.35 },
        { transform: "scale(1)" },
      ],
      { duration: 420, delay: EXIT_HOLD_MS, easing: "ease-out" },
    );
  }
  return clone.animate(
    [
      { opacity: from.opacity, transform: "translateY(0px) scale(1)" },
      { opacity: from.opacity * 0.85, transform: "translateY(2px) scale(0.99)", offset: 0.4 },
      { opacity: 0, transform: "translateY(14px) scale(0.94)" },
    ],
    exitTiming,
  );
}
