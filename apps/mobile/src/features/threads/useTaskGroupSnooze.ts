import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentTaskGroupShell } from "@t3tools/client-runtime/state/task-groups";
import { useState } from "react";

import { useStableCallback } from "../../lib/useStableCallback";
import type { BulkThreadListHandlers } from "./ThreadListSelectionBar";

/** A task group menu's Snooze and Wake, which act on every unsettled member. */
export interface TaskGroupSnoozeHandlers {
  readonly snooze: (group: EnvironmentTaskGroupShell, snoozedUntil: string) => void;
  readonly wake: (group: EnvironmentTaskGroupShell) => void;
}

/** Stable handlers that read the list's threads when the menu acts, not when it renders. */
export function useTaskGroupSnooze(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  actions: Pick<BulkThreadListHandlers, "snoozeThreads" | "unsnoozeThreads">,
): TaskGroupSnoozeHandlers {
  const members = (group: EnvironmentTaskGroupShell) =>
    threads.filter(
      (thread) =>
        thread.environmentId === group.environmentId &&
        thread.taskGroupId === group.id &&
        thread.archivedAt === null &&
        thread.settledOverride !== "settled",
    );
  const snooze = useStableCallback((group: EnvironmentTaskGroupShell, snoozedUntil: string) => {
    void actions.snoozeThreads(members(group), snoozedUntil);
  });
  const wake = useStableCallback((group: EnvironmentTaskGroupShell) => {
    void actions.unsnoozeThreads(members(group).filter((thread) => thread.snoozedUntil != null));
  });
  const [handlers] = useState(() => ({ snooze, wake }));
  return handlers;
}
