import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  newlyDueBacklogItems,
  type EnvironmentBacklogItem,
} from "@t3tools/client-runtime/state/backlog";
import type { AnyRouter } from "@tanstack/react-router";
import type { AtomRegistry } from "effect/reactivity";
import { msg } from "gt-react";
import { AlarmClockIcon } from "lucide-react";

import { getClientSettings } from "../../hooks/useSettings";
import type { MessageResolver } from "../../i18n/messages";
import { backlogEnvironment } from "../../state/backlog";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
} from "../../threadNotifications";
import { toastManager } from "../ui/toast";

const BODY_MAX_CHARS = 140;

/** Announces each To start reminder as its time comes, like a finished thread. App-lifetime. */
export function startBacklogReminderNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
  m: MessageResolver,
): () => void {
  let watched = new Map<string, boolean>();
  const openStatus = () => void router.navigate({ to: "/status" });
  const announce = (entry: EnvironmentBacklogItem) => {
    const title = m(msg("To start reminder"));
    const text = entry.item.text.replace(/\s+/g, " ").trim();
    const body = text.length > BODY_MAX_CHARS ? `${text.slice(0, BODY_MAX_CHARS - 1)}…` : text;
    const { notificationMode: mode, inAppNotificationsEnabled } = getClientSettings();
    if (hasNotificationSound(mode)) {
      void playNotificationSound("input", () =>
        hasNotificationSound(getClientSettings().notificationMode),
      );
    }
    if (document.visibilityState === "visible" && document.hasFocus()) {
      if (!inAppNotificationsEnabled) return;
      const toastId = toastManager.add({
        type: "warning",
        title,
        description: body,
        data: {
          hideCopyButton: true,
          leadingIcon: <AlarmClockIcon aria-hidden className="size-4 text-warning-foreground" />,
        },
        actionProps: {
          children: m(msg("Open status")),
          onClick: () => {
            toastManager.close(toastId);
            openStatus();
          },
        },
      });
      return;
    }
    if (
      !hasDesktopNotifications(mode) ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;
    try {
      const notification = new Notification(title, {
        body,
        tag: `backlog-reminder:${entry.environmentId}:${entry.item.id}:${entry.item.remindAt}`,
        silent: true,
      });
      notification.addEventListener("click", () => {
        notification.close();
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
        openStatus();
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };
  const check = () => {
    const { due, next } = newlyDueBacklogItems(
      watched,
      registry.get(backlogEnvironment.allItemsAtom),
      Date.now(),
    );
    watched = next;
    for (const entry of due) announce(entry);
  };
  const stopItems = registry.subscribe(backlogEnvironment.allItemsAtom, check, {
    immediate: true,
  });
  const stopClock = minuteTick.subscribe(check);
  return () => {
    stopItems();
    stopClock();
  };
}
