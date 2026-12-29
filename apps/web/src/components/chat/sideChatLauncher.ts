import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect } from "react";
import { create } from "zustand";

/** How the chat view showing a thread starts its side chats, for entry points outside it. */
export interface SideChatLauncher {
  readonly threadRef: ScopedThreadRef;
  /** Why the thread cannot start one yet; null when it can. */
  readonly disabledReason: string | null;
  readonly open: () => void;
}

const useSideChatLauncherStore = create<{ readonly launcher: SideChatLauncher | null }>(() => ({
  launcher: null,
}));

/** Returns the unpublish, which leaves a launcher published since in place. */
export function publishSideChatLauncher(launcher: SideChatLauncher): () => void {
  useSideChatLauncherStore.setState({ launcher });
  return () => {
    if (useSideChatLauncherStore.getState().launcher === launcher) {
      useSideChatLauncherStore.setState({ launcher: null });
    }
  };
}

/** Offers `threadRef`'s side chats outside the calling view while it shows them; null offers none. */
export function usePublishSideChatLauncher(
  threadRef: ScopedThreadRef | null,
  disabledReason: string | null,
  open: () => void,
): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this view's side chat entry point to the command palette, which renders outside it
  useEffect(() => {
    if (threadRef === null) return;
    return publishSideChatLauncher({ threadRef, disabledReason, open });
  }, [threadRef, disabledReason, open]);
}

/** The launcher the chat view showing `threadRef` published, if any. */
export function useSideChatLauncher(threadRef: ScopedThreadRef | null): SideChatLauncher | null {
  const threadKey = threadRef === null ? null : scopedThreadKey(threadRef);
  return useSideChatLauncherStore((state) =>
    state.launcher !== null && scopedThreadKey(state.launcher.threadRef) === threadKey
      ? state.launcher
      : null,
  );
}
