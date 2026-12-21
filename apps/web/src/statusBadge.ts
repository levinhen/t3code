import type { AtomRegistry } from "effect/reactivity";

import { getClientSettings, subscribeClientSettings } from "./hooks/useSettings";
import { statusNeedsYouCountAtom } from "./state/statusBoard";
import { setNotificationBadge } from "./threadNotifications";

/**
 * While the status badge setting is on, the app badge (dock, taskbar or favicon) counts the
 * threads that need the user or just finished and the due To start reminders, whatever the
 * notification mode, and notifications stop writing it.
 */
export function startStatusBadge(registry: AtomRegistry.AtomRegistry): () => void {
  let enabled = getClientSettings().statusBadgeEnabled;
  const write = () => {
    // The desktop hides the badge while a window has focus, and clears it (closing pending
    // notifications) when one arrives then, so the count goes out once the window loses focus.
    if (window.desktopBridge && document.hasFocus()) return;
    setNotificationBadge(enabled ? registry.get(statusNeedsYouCountAtom) : 0, "status");
  };
  const writeIfEnabled = () => {
    if (enabled) write();
  };
  const stopCount = registry.subscribe(statusNeedsYouCountAtom, writeIfEnabled);
  const stopSettings = subscribeClientSettings(() => {
    const next = getClientSettings().statusBadgeEnabled;
    if (next === enabled) return;
    enabled = next;
    write();
  });
  window.addEventListener("blur", writeIfEnabled);
  writeIfEnabled();
  return () => {
    stopCount();
    stopSettings();
    window.removeEventListener("blur", writeIfEnabled);
  };
}
