import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useMessages } from "gt-react-native";
import { useCallback, useMemo } from "react";

import { useTaskGroups } from "../../state/taskGroups";
import { useThreadListTaskGroupUi } from "./thread-list-task-group-ui";
import type { ThreadListRowItem } from "./threadList";
import { insertThreadListTaskGroupItems, layoutThreadListTaskGroups } from "./threadListTaskGroups";

/** The thread list's task group blocks, derived once per list rebuild rather than per row. */
export function useThreadListTaskGroups(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentId: EnvironmentId | null;
  readonly projectRefs:
    | ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly projectId: ProjectId }>
    | null
    | undefined;
  readonly searchQuery: string;
  /** The clock rows read, for their snooze menus. */
  readonly now: string;
  /** The clock list membership reads; it moves only at snooze deadlines. */
  readonly layoutTime: string;
  readonly settlementEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly snoozeEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly queuedThreadKeys: ReadonlySet<string>;
  readonly selectedThreadKey: string | null;
  readonly snoozedShelfExpanded: boolean;
  readonly shelfPreferencesLoaded: boolean;
}) {
  const messages = useMessages();
  const groups = useTaskGroups();
  const ui = useThreadListTaskGroupUi();
  const {
    threads,
    environmentId,
    projectRefs,
    searchQuery,
    layoutTime,
    settlementEnvironmentIds,
    snoozeEnvironmentIds,
    queuedThreadKeys,
    selectedThreadKey,
    snoozedShelfExpanded,
    shelfPreferencesLoaded,
  } = input;
  const layout = useMemo(
    () =>
      layoutThreadListTaskGroups({
        threads,
        groups,
        environmentId,
        projectRefs: projectRefs ?? null,
        searchQuery,
        now: layoutTime,
        settlementEnvironmentIds,
        snoozeEnvironmentIds,
        queuedThreadKeys,
        selectedThreadKey,
        snoozedShelfExpanded,
        ui,
      }),
    [
      threads,
      groups,
      environmentId,
      projectRefs,
      searchQuery,
      layoutTime,
      settlementEnvironmentIds,
      snoozeEnvironmentIds,
      queuedThreadKeys,
      selectedThreadKey,
      snoozedShelfExpanded,
      ui,
    ],
  );
  const snoozeLabelNow = `${input.now.slice(0, 16)}:00.000Z`;
  const insert = useCallback(
    (items: ThreadListRowItem[]) =>
      insertThreadListTaskGroupItems(
        items,
        layout,
        { snoozeLabelNow, snoozeEnvironmentIds, queuedThreadKeys, resolve: messages },
        { snoozedShelfExpanded, shelfDisabled: !shelfPreferencesLoaded },
      ),
    [
      layout,
      snoozeLabelNow,
      snoozeEnvironmentIds,
      queuedThreadKeys,
      messages,
      snoozedShelfExpanded,
      shelfPreferencesLoaded,
    ],
  );
  return { layout, insert };
}
