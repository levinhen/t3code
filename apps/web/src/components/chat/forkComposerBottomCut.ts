/**
 * Tells composerBottomCut.css how much of the chat lies below the composer card: the spacer, and
 * the context row while it stays. Both edges move together while the composer glides or resizes.
 */
export function publishComposerBottomCut(overlay: HTMLElement | null) {
  const stack = overlay?.querySelector<HTMLElement>('[data-chat-composer-stack="true"]');
  const card = stack?.querySelector<HTMLElement>('[data-slot="composer-host"]');
  if (!overlay || !stack || !card) return;
  const cut = stack.getBoundingClientRect().bottom - card.getBoundingClientRect().bottom;
  overlay.parentElement?.style.setProperty("--composer-bottom-cut", `${Math.max(0, cut)}px`);
}
