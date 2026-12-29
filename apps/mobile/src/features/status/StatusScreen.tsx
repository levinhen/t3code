import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { useNavigation } from "@react-navigation/native";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isBacklogReminderDue,
  splitDueBacklogItems,
  type EnvironmentBacklogItem,
} from "@t3tools/client-runtime/state/backlog";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  buildStatusBoard,
  STATUS_COLUMNS,
  statusCardCount,
  statusCardSubCount,
  type StatusBoard,
  type StatusCard,
  type StatusColumn,
  type StatusSubGroupCard,
  type StatusThreadCard,
} from "@t3tools/client-runtime/state/status-board";
import {
  threadHasUnseenCompletion,
  threadTitleSnoozes,
} from "@t3tools/client-runtime/state/thread-list";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { MenuAction } from "@react-native-menu/menu";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { NextStepOffer } from "@t3tools/contracts/backlog";
import { msg, part, plural, useGT, useMessages, type Msg } from "gt-react-native";
import { memo, use, useEffect, useState, type ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { ProviderInstanceIcon } from "../../components/ProviderIcon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { usePaneRole } from "../../components/ui/Pane";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import { useNowMinuteMs } from "../../lib/clock";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { appAtomRegistry } from "../../state/atom-registry";
import { backlogEnvironment } from "../../state/backlog";
import { serverEnvironment } from "../../state/server";
import { useProjects } from "../../state/entities";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentThreadShells, threadEnvironment, threadFamilies } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  createNewTaskDraft,
  getComposerDraftSnapshot,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { useWorkspaceState } from "../../state/workspace";
import { useAtomValueWhileVisible, useHomeRouteVisible } from "../home/home-route-visibility";
import { useThreadListActions } from "../home/useThreadListActions";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { WorkspaceListEmptyDetail } from "../layout/workspace/WorkspaceListEmptyDetail";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import { openSettings } from "../settings/settings-navigation";
import { CustomSnoozeSheet } from "../threads/CustomSnoozeSheet";
import { setNewTaskGroupChoice } from "../threads/new-task-group-choice";
import { ThreadRowStatus, threadRowStatusLabel } from "../threads/thread-list-items";
import {
  selectedThreadRowColors,
  THREAD_LIST_SIDEBAR_ROW_CONTAINER_STYLE,
  THREAD_LIST_SIDEBAR_ROW_STYLE,
} from "../threads/thread-list-row-appearance";
import {
  useThreadRowProviderInstanceResolver,
  type ThreadRowProviderInstance,
} from "../threads/thread-provider-instance";
import { resolveThreadListRowStatus } from "../threads/threadList";

/** The board's columns in the order they need the user, then the folded ones. */
type StatusSection = StatusColumn | "reminders" | "backlog";

const SECTIONS: ReadonlyArray<StatusSection> = [
  "attention",
  "reminders",
  "done",
  "continue",
  "working",
  "idle",
  "backlog",
];

/** Sections that start folded, so what needs the user comes first. */
const FOLDED_SECTIONS: ReadonlySet<StatusSection> = new Set(["idle", "backlog"]);

const COLUMN_TITLES: Readonly<Record<StatusSection, string | Msg>> = {
  attention: msg({ context: "status board column: threads waiting on the user" })`Needs you`,
  working: msg({ context: "status board column: threads at work" })`In progress`,
  done: msg({ context: "status board column: finished threads not yet read" })`Just finished`,
  continue: msg({
    context: "status board column: threads whose agent offered a next step the user has not taken",
  })`To continue`,
  backlog: msg({ context: "status board column: work the user means to start later" })`To start`,
  reminders: msg({
    context: "status board column: To start items whose reminder time has come",
  })`Reminders`,
  idle: msg({
    context: "status board column: threads with nothing left to do, ready to settle",
  })`Ready to settle`,
};

const COLUMN_TINT: Readonly<Record<StatusSection, string>> = {
  attention: "accent-warning-foreground",
  working: "accent-adaptive-sky-600-400",
  done: "accent-adaptive-emerald-700-300",
  continue: "accent-primary",
  backlog: "accent-foreground-muted",
  reminders: "accent-warning-foreground",
  idle: "accent-foreground-muted",
};

/** Projects a new To start item can go under, the ones with the latest threads first. */
const RECENT_PROJECT_CHOICES = 8;

type StatusItem =
  | {
      readonly kind: "summary";
      readonly key: string;
      readonly waitingThreads: number;
      readonly reminders: number;
      readonly breakdown: string;
    }
  | {
      readonly kind: "header";
      readonly key: string;
      readonly column: StatusSection;
      readonly count: number;
      /** Set for a section that folds: whether it is folded now. */
      readonly folded: boolean | null;
    }
  | { readonly kind: "empty"; readonly key: string; readonly column: StatusSection }
  | {
      readonly kind: "backlog";
      readonly key: string;
      readonly column: "reminders" | "backlog";
      readonly entry: EnvironmentBacklogItem;
    }
  | {
      readonly kind: "thread";
      readonly key: string;
      readonly column: StatusColumn;
      readonly card: StatusThreadCard;
    }
  | {
      readonly kind: "subs";
      readonly key: string;
      readonly column: StatusColumn;
      readonly card: StatusSubGroupCard;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "member";
      readonly key: string;
      readonly column: StatusColumn;
      readonly thread: EnvironmentThreadShell;
    }
  | { readonly kind: "loading"; readonly key: string; readonly count: number };

interface StatusRowHandlers {
  readonly onOpen: (thread: EnvironmentThreadShell) => void;
  readonly onSettle: (thread: EnvironmentThreadShell) => void;
  readonly onStop: (threads: ReadonlyArray<EnvironmentThreadShell>) => void;
  readonly onToggle: (card: StatusSubGroupCard) => void;
  readonly onContinue: (thread: EnvironmentThreadShell, step: NextStepOffer) => void;
  readonly onPutOff: (thread: EnvironmentThreadShell, step: NextStepOffer) => void;
}

/** A turn Stop can interrupt. */
const NO_SUBS: ReadonlyArray<EnvironmentThreadShell> = [];

const isStoppable = (thread: EnvironmentThreadShell) =>
  thread.runtime !== null &&
  ["queued", "starting", "preparing", "running", "waiting"].includes(thread.runtime.status);

const activityTimestamp = (thread: EnvironmentThreadShell) =>
  resolveThreadActivityTimestamp(thread) ?? thread.updatedAt;

/** The board with only the threads whose title, or whose parent's title, has `query` in it. */
function filterStatusBoard(board: StatusBoard, query: string): StatusBoard {
  const needle = query.trim().toLocaleLowerCase();
  if (needle === "") return board;
  const matches = (thread: EnvironmentThreadShell | null) =>
    thread !== null && thread.title.toLocaleLowerCase().includes(needle);
  const filtered = {} as Record<StatusColumn, StatusCard[]>;
  for (const column of STATUS_COLUMNS) {
    filtered[column] = board[column].flatMap((card): StatusCard[] => {
      if (card.kind === "thread") return matches(card.thread) || matches(card.parent) ? [card] : [];
      if (matches(card.parent)) return [card];
      const threads = card.threads.filter(matches);
      return threads.length === 0
        ? []
        : [{ ...card, threads, unloadedCount: 0, unloadedFailedCount: 0 }];
    });
  }
  return filtered;
}

/** Holds a parent's family in the merged rows while its sub group is open, so finished subs list. */
function StatusFamilyMount(props: { readonly parentKey: string }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the family in the thread family registry while the group is open
  useEffect(() => {
    const ref = parseScopedThreadKey(props.parentKey);
    if (ref === null) return;
    return threadFamilies.mount(appAtomRegistry, ref.environmentId, ref.threadId);
  }, [props.parentKey]);
  return null;
}

export function StatusScreen(props: { readonly sidebar?: boolean } = {}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const primaryColumn = use(NativePrimaryColumnContext);
  const paneRole = usePaneRole();
  const { layout, startNewTask } = useAdaptiveWorkspaceLayout();
  const { state: catalogState } = useWorkspaceState();
  const workspace = useWorkspaceTabControls();
  const query = useWorkspaceTabsSelector((state) => state.tabs.status.query) ?? "";
  const insets = useSafeAreaInsets();
  const contentTopInset = useContentTopInset();
  // UIKit insets the list by its column's safe area, which this context can report as 0.
  const columnSafeBottom = useNativeColumnLayoutMetrics()?.safeArea.bottom;
  const bottomSafeArea =
    Platform.OS === "ios" ? (columnSafeBottom ?? insets.bottom) : insets.bottom;
  // Stop rebuilding the board while a thread covers the list.
  const visible = useHomeRouteVisible();
  const threads = useAtomValueWhileVisible(environmentThreadShells.quietThreadShellsAtom, visible);
  const delegatedUnderParent = useAtomValueWhileVisible(
    environmentThreadShells.delegatedUnderParentAtom,
    visible,
  );
  const idleSubagents = useAtomValueWhileVisible(
    environmentThreadShells.idleSubagentsAtom,
    visible,
  );
  const hiddenThreadKeys = useAtomValueWhileVisible(
    environmentThreadShells.hiddenThreadKeysAtom,
    visible,
  );
  const nextSteps = useAtomValueWhileVisible(backlogEnvironment.allNextStepOffersAtom, visible);
  const backlogItems = useAtomValueWhileVisible(backlogEnvironment.allItemsAtom, visible);
  const addBacklogItem = useAtomCommand(backlogEnvironment.add, "save to To start");
  const removeBacklogItem = useAtomCommand(backlogEnvironment.remove, "remove from To start");
  const setBacklogReminder = useAtomCommand(backlogEnvironment.setReminder, "set the reminder");
  const [customReminderFor, setCustomReminderFor] = useState<EnvironmentBacklogItem | null>(null);
  const recordNextStep = useAtomCommand(orchestrationEnvironment.v2.recordNextStepActivity, {
    reportFailure: false,
    reportDefect: false,
  });
  const nowMs = useNowMinuteMs(visible);
  const { providersByEnvironmentId } = useAtomValue(threadListEnvironmentsAtom);
  const resolveProviderInstance = useThreadRowProviderInstanceResolver(providersByEnvironmentId);
  const projects = useProjects();
  const selectDetail = useSelectWorkspaceDetail();
  const { settleThread } = useThreadListActions();
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, "stop thread");
  // Open groups, each with the parent whose finished subs it loads. That is fixed when it opens:
  // following the unloaded count would drop the family as soon as it loads, and load it again.
  const [expanded, setExpanded] = useState<ReadonlyMap<string, string | null>>(() => new Map());
  const [unfolded, setUnfolded] = useState<ReadonlySet<StatusSection>>(() => new Set());

  const sidebar = props.sidebar === true || (primaryColumn !== null && paneRole === "sidebar");
  if (layout.usesSplitView && !primaryColumn && !props.sidebar) {
    return (
      <WorkspaceListEmptyDetail
        hasConnections={catalogState.hasConnections}
        onAddConnection={() => openSettings(navigation, "SettingsEnvironmentNew")}
        onStartNewTask={startNewTask}
      />
    );
  }

  const board = filterStatusBoard(
    buildStatusBoard({
      threads,
      delegatedUnderParent,
      idleSubagents,
      hiddenThreadKeys,
      nextSteps,
      now: new Date(nowMs).toISOString(),
    }),
    query,
  );
  const needle = query.trim().toLocaleLowerCase();
  const { due: reminders, rest: backlog } = splitDueBacklogItems(
    needle === ""
      ? backlogItems
      : backlogItems.filter((entry) => entry.item.text.toLocaleLowerCase().includes(needle)),
    nowMs,
  );
  const projectTitles = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project.title] as const),
  );
  const countOf = (column: StatusColumn) =>
    board[column].reduce((total, card) => total + statusCardCount(card), 0);
  // A search shows its matches in every section.
  const isFolded = (column: StatusSection) =>
    FOLDED_SECTIONS.has(column) && needle === "" && !unfolded.has(column);
  const items: StatusItem[] = [
    {
      kind: "summary",
      key: "summary",
      waitingThreads: countOf("attention") + countOf("done") + countOf("continue"),
      reminders: reminders.length,
      breakdown: [
        ...(["attention", "done", "continue"] as const)
          .filter((column) => countOf(column) > 0)
          .map((column) => `${m(COLUMN_TITLES[column])} ${countOf(column)}`),
        ...(reminders.length > 0 ? [`${m(COLUMN_TITLES.reminders)} ${reminders.length}`] : []),
        ...(countOf("working") > 0 ? [`${m(COLUMN_TITLES.working)} ${countOf("working")}`] : []),
      ].join(" · "),
    },
  ];
  for (const column of SECTIONS) {
    const foldable = FOLDED_SECTIONS.has(column);
    const folded = isFolded(column);
    if (column === "reminders") {
      if (reminders.length === 0) continue;
      items.push({
        kind: "header",
        key: "header:reminders",
        column,
        count: reminders.length,
        folded: null,
      });
      for (const entry of reminders) {
        items.push({
          kind: "backlog",
          key: `reminder:${entry.environmentId}:${entry.item.id}`,
          column,
          entry,
        });
      }
      continue;
    }
    if (column === "backlog") {
      items.push({
        kind: "header",
        key: "header:backlog",
        column,
        count: backlog.length,
        folded,
      });
      if (folded) continue;
      if (backlog.length === 0 && reminders.length === 0)
        items.push({ kind: "empty", key: "empty:backlog", column });
      for (const entry of backlog) {
        items.push({
          kind: "backlog",
          key: `backlog:${entry.environmentId}:${entry.item.id}`,
          column,
          entry,
        });
      }
      continue;
    }
    const cards = board[column];
    // Sections that never fold only show when they hold something.
    if (!foldable && cards.length === 0) continue;
    items.push({
      kind: "header",
      key: `header:${column}`,
      column,
      count: countOf(column),
      folded: foldable ? folded : null,
    });
    if (folded) continue;
    if (cards.length === 0) items.push({ kind: "empty", key: `empty:${column}`, column });
    for (const card of cards) {
      if (card.kind === "thread") {
        items.push({ kind: "thread", key: `${column}:${card.key}`, column, card });
        continue;
      }
      const open = expanded.has(card.key);
      items.push({ kind: "subs", key: card.key, column, card, expanded: open });
      if (!open) continue;
      for (const thread of card.threads) {
        items.push({
          kind: "member",
          key: `${card.key}:${thread.environmentId}:${thread.id}`,
          column,
          thread,
        });
      }
      if (card.unloadedCount > 0) {
        items.push({ kind: "loading", key: `${card.key}:loading`, count: card.unloadedCount });
      }
    }
  }

  const openThread = (thread: EnvironmentThreadShell) =>
    selectDetail({
      name: "Thread",
      params: { environmentId: String(thread.environmentId), threadId: String(thread.id) },
    });
  const handlers: StatusRowHandlers = {
    onOpen: openThread,
    // Puts the step in the thread's composer, unless the user already wrote something there.
    onContinue: async (thread, step) => {
      await waitForComposerDraftsLoaded().catch(() => undefined);
      const draftKey = scopedThreadKey(thread.environmentId, thread.id);
      if (getComposerDraftSnapshot(draftKey).text.trim() === "") {
        setComposerDraftText(draftKey, step.prompt);
      }
      openThread(thread);
    },
    onPutOff: async (thread, step) => {
      const result = await addBacklogItem({
        environmentId: thread.environmentId,
        input: {
          text: step.prompt,
          projectId: thread.projectId,
          taskGroupId: thread.taskGroupId ?? null,
          sourceThreadId: thread.id,
        },
      });
      if (result._tag !== "Success") return;
      void recordNextStep({
        environmentId: thread.environmentId,
        input: { threadId: thread.id, runId: step.runId, activity: "later", step: 0 },
      });
    },
    onSettle: (thread) => void settleThread(thread),
    onStop: (stopping) => {
      for (const thread of stopping) {
        void interruptTurn({ environmentId: thread.environmentId, input: { threadId: thread.id } });
      }
    },
    onToggle: (card) =>
      setExpanded((current) => {
        const next = new Map(current);
        if (!next.delete(card.key)) {
          next.set(card.key, card.unloadedCount > 0 ? card.parentKey : null);
        }
        return next;
      }),
  };
  const selectedThreadKey = primaryColumn?.selectedThreadKey ?? null;
  const isSelected = (thread: EnvironmentThreadShell) =>
    selectedThreadKey !== null &&
    scopedThreadKey(thread.environmentId, thread.id) === selectedThreadKey;
  const projectTitleOf = (thread: EnvironmentThreadShell) =>
    projectTitles.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
  const latestActivity = new Map<string, string>();
  for (const thread of threads) {
    const key = `${thread.environmentId}:${thread.projectId}`;
    const at = activityTimestamp(thread);
    if ((latestActivity.get(key) ?? "") < at) latestActivity.set(key, at);
  }
  const projectChoices = projects
    .filter((project) => !project.archivedAt)
    .map((project) => ({
      project,
      at: latestActivity.get(`${project.environmentId}:${project.id}`) ?? "",
    }))
    .sort((left, right) => right.at.localeCompare(left.at))
    .slice(0, RECENT_PROJECT_CHOICES)
    .map(({ project }) => project);
  const captureInto = (project: EnvironmentProject) =>
    Dialog.prompt({
      title: gt`Add to To start`,
      message: project.title,
      placeholder: gt`What to start later, as you'd ask an agent`,
      initialValue: "",
      confirmText: gt`Add`,
      onConfirm: (value) => {
        const text = value.trim();
        if (text === "") return;
        void addBacklogItem({
          environmentId: project.environmentId,
          input: { text, projectId: project.id },
        });
      },
    });
  // Opens a new thread with the item in its composer, and takes it off the list.
  const startBacklogItem = async ({ environmentId, item }: EnvironmentBacklogItem) => {
    try {
      await waitForComposerDraftsLoaded();
    } catch {
      Dialog.alert(gt`Could not start`, gt`Drafts could not be loaded.`);
      return;
    }
    const draftKey = createNewTaskDraft({ environmentId, projectId: item.projectId });
    if (item.taskGroupId !== null) {
      setNewTaskGroupChoice(draftKey, { kind: "existing", taskGroupId: item.taskGroupId });
    }
    setComposerDraftText(draftKey, item.text);
    selectDetail({
      name: "Thread",
      params: { draft: { environmentId, projectId: item.projectId, draftId: draftKey } },
    });
    void removeBacklogItem({ environmentId, input: { id: item.id } });
  };
  const remindBacklogItem = (
    { environmentId, item }: EnvironmentBacklogItem,
    remindAt: string | null,
  ) => void setBacklogReminder({ environmentId, input: { id: item.id, remindAt } });

  return (
    <View className={sidebar ? "flex-1 bg-drawer" : "flex-1 bg-screen"}>
      <WorkspaceListHeader
        accessibilityLabel={gt`T3 Code, Status`}
        onOpenEnvironments={() => openSettings(navigation, "SettingsEnvironments")}
        search={{
          value: query,
          onChangeText: (next) =>
            workspace?.dispatch({ type: "query", query: next, tab: "status" }),
          placeholder: gt({ context: "search field placeholder" })`Search`,
          accessibilityLabel: gt`Search threads`,
        }}
        filter={{ customized: false, items: [] }}
      />
      {[...new Set(expanded.values())].map((parentKey) =>
        parentKey === null ? null : <StatusFamilyMount key={parentKey} parentKey={parentKey} />,
      )}
      <LegendList
        data={items}
        extraData={selectedThreadKey}
        keyExtractor={(item) => item.key}
        getItemType={(item) => item.kind}
        estimatedItemSize={72}
        drawDistance={1_000}
        alwaysBounceVertical
        showsVerticalScrollIndicator={Platform.OS !== "android"}
        renderScrollComponent={Platform.OS === "ios" ? NativeScrollView : undefined}
        contentInsetAdjustmentBehavior="never"
        contentInset={Platform.OS === "ios" ? { top: contentTopInset } : undefined}
        contentContainerStyle={{
          paddingBottom: Math.max(bottomSafeArea, workspace?.bottomClearance ?? 0),
        }}
        renderItem={({ item }) => {
          switch (item.kind) {
            case "summary":
              return (
                <View className="gap-0.5 px-4 pt-4">
                  <Text
                    className={cn(
                      "text-xl font-t3-bold",
                      sidebar ? "text-drawer-foreground" : "text-foreground",
                    )}
                  >
                    {item.waitingThreads + item.reminders === 0
                      ? gt`Nothing waiting on you`
                      : item.waitingThreads === 0
                        ? gt`${plural(
                            { count: item.reminders },
                            {
                              one: part`${{ count: item.reminders }} reminder waiting on you`,
                              other: part`${{ count: item.reminders }} reminders waiting on you`,
                            },
                          )}`
                        : item.reminders === 0
                          ? gt`${plural(
                              { count: item.waitingThreads },
                              {
                                one: part`${{ count: item.waitingThreads }} thread waiting on you`,
                                other: part`${{ count: item.waitingThreads }} threads waiting on you`,
                              },
                            )}`
                          : gt`${{ count: item.waitingThreads + item.reminders }} things waiting on you`}
                  </Text>
                  {item.breakdown === "" ? null : (
                    <Text
                      numberOfLines={1}
                      className={cn(
                        "text-xs",
                        sidebar ? "text-drawer-foreground-muted" : "text-foreground-muted",
                      )}
                    >
                      {item.breakdown}
                    </Text>
                  )}
                </View>
              );
            case "header": {
              const { column, folded } = item;
              const title = (
                <>
                  {folded === null ? null : (
                    <SymbolView
                      name={folded ? "chevron.right" : "chevron.down"}
                      size={11}
                      tintColorClassName="accent-icon-muted"
                    />
                  )}
                  <SymbolView
                    name="circle.fill"
                    size={8}
                    tintColorClassName={COLUMN_TINT[column]}
                  />
                  <Text
                    accessibilityRole="header"
                    className={cn(
                      "text-sm font-t3-bold",
                      sidebar ? "text-drawer-foreground" : "text-foreground",
                    )}
                  >
                    {m(COLUMN_TITLES[column])}
                  </Text>
                  <Text
                    className={cn(
                      "text-sm tabular-nums",
                      sidebar ? "text-drawer-foreground-muted" : "text-foreground-muted",
                    )}
                  >
                    {item.count}
                  </Text>
                </>
              );
              return (
                <View className="flex-row items-center gap-2 px-4 pt-5 pb-1.5">
                  {folded === null ? (
                    title
                  ) : (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: !folded }}
                      hitSlop={8}
                      className="flex-row items-center gap-2"
                      onPress={() =>
                        setUnfolded((current) => {
                          const next = new Set(current);
                          if (!next.delete(column)) next.add(column);
                          return next;
                        })
                      }
                    >
                      {title}
                    </Pressable>
                  )}
                  {column === "backlog" && projectChoices.length > 0 ? (
                    <>
                      <View className="flex-1" />
                      <Menu
                        title={gt`Add to To start`}
                        actions={projectChoices.map((project) => ({
                          id: `${project.environmentId}:${project.id}`,
                          title: project.title,
                        }))}
                        onPressAction={({ nativeEvent }) => {
                          const project = projectChoices.find(
                            (each) => `${each.environmentId}:${each.id}` === nativeEvent.event,
                          );
                          if (project) captureInto(project);
                        }}
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={gt`Add to To start`}
                          hitSlop={8}
                        >
                          <SymbolView
                            name="plus"
                            size={16}
                            tintColorClassName="accent-icon-muted"
                          />
                        </Pressable>
                      </Menu>
                    </>
                  ) : null}
                </View>
              );
            }
            case "empty":
              return (
                <Text
                  className={cn(
                    "px-4 pb-2 text-sm",
                    sidebar ? "text-drawer-foreground-muted" : "text-foreground-muted",
                  )}
                >
                  {item.column === "backlog"
                    ? gt({
                        context: "empty To start column on the status board",
                      })`Nothing saved for later. Agents add here when you ask them to.`
                    : gt({ context: "empty status board column" })`Nothing here`}
                </Text>
              );
            case "backlog":
              return (
                <StatusBacklogRow
                  entry={item.entry}
                  projectTitle={
                    projectTitles.get(`${item.entry.environmentId}:${item.entry.item.projectId}`) ??
                    null
                  }
                  sidebar={sidebar}
                  nowMs={nowMs}
                  onStart={(entry) => void startBacklogItem(entry)}
                  onRemove={({ environmentId, item: removed }) =>
                    void removeBacklogItem({ environmentId, input: { id: removed.id } })
                  }
                  onRemind={remindBacklogItem}
                  onCustomRemind={setCustomReminderFor}
                />
              );
            case "thread":
              return (
                <StatusThreadRow
                  thread={item.card.thread}
                  parent={item.card.parent}
                  subs={item.card.subs}
                  subCount={statusCardSubCount(item.card)}
                  nextStep={item.card.nextStep}
                  column={item.column}
                  nested={false}
                  projectTitle={projectTitleOf(item.card.thread)}
                  providerInstance={resolveProviderInstance(item.card.thread)}
                  selected={isSelected(item.card.thread)}
                  sidebar={sidebar}
                  handlers={handlers}
                />
              );
            case "member":
              return (
                <StatusThreadRow
                  thread={item.thread}
                  parent={null}
                  subs={NO_SUBS}
                  subCount={0}
                  nextStep={null}
                  column={item.column}
                  nested
                  projectTitle={null}
                  providerInstance={resolveProviderInstance(item.thread)}
                  selected={isSelected(item.thread)}
                  sidebar={sidebar}
                  handlers={handlers}
                />
              );
            case "subs":
              return (
                <StatusSubGroupRow
                  card={item.card}
                  column={item.column}
                  expanded={item.expanded}
                  providerInstances={item.card.threads.map(resolveProviderInstance)}
                  sidebar={sidebar}
                  handlers={handlers}
                />
              );
            case "loading":
              return (
                <Text
                  className={cn(
                    "py-2 pr-4 pl-14 text-xs",
                    sidebar ? "text-drawer-foreground-muted" : "text-foreground-muted",
                  )}
                >
                  {gt`${plural(
                    { count: item.count },
                    {
                      one: part`Loading ${{ count: item.count }} finished sub…`,
                      other: part`Loading ${{ count: item.count }} finished subs…`,
                    },
                  )}`}
                </Text>
              );
          }
        }}
      />
      {customReminderFor ? (
        <CustomSnoozeSheet
          copy={{
            title: gt`Custom reminder`,
            confirm: gt({ context: "verb, confirm button for a reminder time" })`Set reminder`,
          }}
          onClose={() => setCustomReminderFor(null)}
          onSnooze={(remindAt) => remindBacklogItem(customReminderFor, remindAt)}
        />
      ) : null}
    </View>
  );
}

function rowColors(selected: boolean, sidebar: boolean) {
  return {
    foreground: selected
      ? selectedThreadRowColors.foregroundClassName
      : sidebar
        ? "text-drawer-foreground"
        : "text-foreground",
    muted: selected
      ? selectedThreadRowColors.mutedForegroundClassName
      : sidebar
        ? "text-drawer-foreground-muted"
        : "text-foreground-muted",
  };
}

/** The pressable shell every status row shares, with an optional long-press menu. */
function StatusRowFrame(props: {
  readonly accessibilityLabel: string;
  readonly selected: boolean;
  readonly sidebar: boolean;
  readonly nested: boolean;
  readonly menuTitle: string;
  readonly actions: ReadonlyArray<MenuAction>;
  readonly onAction: (id: string) => void;
  readonly onPress: () => void;
  readonly accessibilityState?: { readonly expanded?: boolean; readonly selected?: boolean };
  readonly children: ReactNode;
}) {
  const row = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      accessibilityState={props.accessibilityState ?? { selected: props.selected }}
      accessibilityActions={props.actions.map((action) => ({
        name: action.id ?? "",
        label: action.title,
      }))}
      onAccessibilityAction={(event) => props.onAction(event.nativeEvent.actionName)}
      onPress={props.onPress}
      style={props.sidebar ? THREAD_LIST_SIDEBAR_ROW_STYLE : undefined}
      className={cn(
        "flex-row gap-3 overflow-hidden",
        !props.sidebar &&
          (props.nested ? "pr-4 pl-11 active:bg-row-hover" : "px-4 active:bg-row-hover"),
        props.sidebar && "bg-drawer",
        props.sidebar && props.nested && "pl-8",
        props.sidebar && !props.selected && "active:bg-thread-hover",
        props.selected && "bg-thread-selected",
      )}
    >
      {props.children}
    </Pressable>
  );
  return (
    <View style={props.sidebar ? THREAD_LIST_SIDEBAR_ROW_CONTAINER_STYLE : undefined}>
      {props.actions.length === 0 ? (
        row
      ) : (
        <Menu
          shouldOpenOnLongPress
          title={props.menuTitle}
          actions={[...props.actions]}
          onPressAction={({ nativeEvent }) => props.onAction(nativeEvent.event)}
        >
          {row}
        </Menu>
      )}
    </View>
  );
}

const StatusThreadRow = memo(function StatusThreadRow(props: {
  readonly thread: EnvironmentThreadShell;
  readonly parent: EnvironmentThreadShell | null;
  /** Subs folded into this row; `subCount` adds the ones the shell left out. */
  readonly subs: ReadonlyArray<EnvironmentThreadShell>;
  readonly subCount: number;
  readonly nextStep: NextStepOffer | null;
  readonly column: StatusColumn;
  readonly nested: boolean;
  readonly projectTitle: string | null;
  readonly providerInstance: ThreadRowProviderInstance | null;
  readonly selected: boolean;
  readonly sidebar: boolean;
  readonly handlers: StatusRowHandlers;
}) {
  const gt = useGT();
  const m = useMessages();
  const { thread, nextStep, handlers } = props;
  const { foreground, muted } = rowColors(props.selected, props.sidebar);
  const status = resolveThreadListRowStatus(thread);
  const statusLabel = threadRowStatusLabel(status, {
    goalActive: thread.goal?.status === "active",
    unread: status === "ready" && threadHasUnseenCompletion(thread),
  });
  const stoppable = props.column === "working" ? [thread, ...props.subs].filter(isStoppable) : [];
  const canSettle =
    props.parent === null &&
    !props.nested &&
    props.column !== "working" &&
    thread.settledOverride !== "settled";
  const actions: MenuAction[] = [
    ...(nextStep
      ? [
          {
            id: "continue",
            title: gt`Continue with the next step`,
            image: "arrow.turn.down.right",
          },
          { id: "put-off", title: gt`Save the next step to To start`, image: "text.badge.plus" },
        ]
      : []),
    ...(stoppable.length > 0 ? [{ id: "stop", title: gt`Stop`, image: "stop.fill" }] : []),
    ...(canSettle ? [{ id: "settle", title: gt`Settle`, image: "checkmark.circle" }] : []),
  ];
  const subtitle = props.nested
    ? null
    : props.parent !== null
      ? `↳ ${props.parent.title}`
      : props.projectTitle;
  const subCount = props.subCount;
  const subsLabel =
    subCount === 0
      ? null
      : gt`${plural({ count: subCount }, { one: part`${{ count: subCount }} sub`, other: part`${{ count: subCount }} subs` })}`;
  return (
    <StatusRowFrame
      accessibilityLabel={[
        thread.title,
        statusLabel?.label == null ? null : m(statusLabel.label),
        subtitle,
        subsLabel,
      ]
        .filter((part) => part !== null)
        .join(", ")}
      selected={props.selected}
      sidebar={props.sidebar}
      nested={props.nested}
      menuTitle={thread.title}
      actions={actions}
      onAction={(id) => {
        if (id === "stop") handlers.onStop(stoppable);
        if (id === "settle") handlers.onSettle(thread);
        if (id === "continue" && nextStep) handlers.onContinue(thread, nextStep);
        if (id === "put-off" && nextStep) handlers.onPutOff(thread, nextStep);
      }}
      onPress={() => handlers.onOpen(thread)}
    >
      <View className={cn("self-start", props.sidebar ? "pt-0.5" : "pt-3")}>
        {props.providerInstance ? (
          <ProviderInstanceIcon
            provider={props.providerInstance.driverKind}
            displayName={props.providerInstance.displayName}
            accentColor={props.providerInstance.accentColor}
            showBadge={props.providerInstance.showBadge}
            size={props.nested ? 14 : 18}
          />
        ) : (
          <View style={{ width: props.nested ? 14 : 18 }} />
        )}
      </View>
      <View
        className={cn(
          "min-w-0 flex-1 gap-1",
          !props.sidebar && "border-b border-border-subtle py-2.5",
        )}
      >
        <View className="flex-row items-center gap-1.5">
          <Text
            className={cn(
              "min-w-0 flex-1",
              props.nested ? "text-sm" : "text-base leading-5 font-t3-medium",
              foreground,
            )}
            numberOfLines={props.nested ? 1 : 2}
          >
            {thread.title}
          </Text>
          <Text className={cn("self-start pt-0.5 text-2xs tabular-nums", muted)}>
            <RelativeTime timestamp={activityTimestamp(thread)} />
          </Text>
        </View>
        {statusLabel || subtitle || subsLabel ? (
          <View className="flex-row items-center gap-2">
            {statusLabel ? (
              <ThreadRowStatus
                environmentId={thread.environmentId}
                selected={props.selected}
                value={{
                  kind: "run",
                  label: statusLabel,
                  timerStartedAt:
                    status === "working"
                      ? resolveThreadWorkingStartedAt(thread)
                      : status === "waiting"
                        ? (thread.latestRun?.completedAt ?? null)
                        : null,
                }}
              />
            ) : null}
            {subtitle ? (
              <Text className={cn("min-w-0 flex-1 text-xs", muted)} numberOfLines={1}>
                {subtitle}
              </Text>
            ) : null}
            {subsLabel ? (
              <Text className={cn("ml-auto text-xs tabular-nums", muted)}>{subsLabel}</Text>
            ) : null}
          </View>
        ) : null}
        {nextStep ? (
          <View className="flex-row items-start gap-1.5">
            <View className="pt-0.5">
              <SymbolView
                name="arrow.uturn.forward"
                size={12}
                tintColorClassName="accent-icon-muted"
              />
            </View>
            <Text className={cn("min-w-0 flex-1 text-xs", foreground)} numberOfLines={2}>
              {nextStep.prompt}
            </Text>
            {nextStep.stepCount > 1 ? (
              <Text className={cn("text-xs tabular-nums", muted)}>+{nextStep.stepCount - 1}</Text>
            ) : null}
          </View>
        ) : null}
      </View>
    </StatusRowFrame>
  );
});

const StatusBacklogRow = memo(function StatusBacklogRow(props: {
  readonly entry: EnvironmentBacklogItem;
  readonly projectTitle: string | null;
  readonly sidebar: boolean;
  /** The list's minute, so the reminder presets and due tint follow the clock. */
  readonly nowMs: number;
  readonly onStart: (entry: EnvironmentBacklogItem) => void;
  readonly onRemove: (entry: EnvironmentBacklogItem) => void;
  readonly onRemind: (entry: EnvironmentBacklogItem, remindAt: string | null) => void;
  readonly onCustomRemind: (entry: EnvironmentBacklogItem) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { entry } = props;
  const { foreground, muted } = rowColors(false, props.sidebar);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(entry.environmentId));
  const canStart = props.projectTitle !== null;
  const remindAt = entry.item.remindAt ?? null;
  const due = isBacklogReminderDue(entry.item, props.nowMs);
  const reminderLabel =
    remindAt === null
      ? null
      : gt({ context: "when a To start item reminds the user" })`Reminder: ${{
          time: new Date(remindAt).toLocaleString(undefined, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          }),
        }}`;
  const presets = serverConfig
    ? threadTitleSnoozes(new Date(props.nowMs), serverConfig.settings.snoozePresets, m).filter(
        (preset) => preset.id !== "indefinite",
      )
    : [];
  const actions: MenuAction[] = [
    ...(canStart ? [{ id: "start", title: gt`Start in a new thread`, image: "play" }] : []),
    {
      id: "remind-menu",
      title: gt`Remind me`,
      image: "alarm",
      subactions: [
        ...presets.map((preset) => ({
          id: `remind:${preset.id}`,
          title: preset.title,
          subtitle: preset.subtitle,
        })),
        { id: "remind-custom", title: gt({ context: "custom reminder time" })`Custom…` },
        ...(remindAt === null ? [] : [{ id: "remind-clear", title: gt`Clear reminder` }]),
      ],
    },
    {
      id: "remove",
      title: gt`Remove from To start`,
      image: "trash",
      attributes: { destructive: true },
    },
  ];
  return (
    <StatusRowFrame
      accessibilityLabel={[entry.item.text, props.projectTitle, reminderLabel]
        .filter(Boolean)
        .join(", ")}
      selected={false}
      sidebar={props.sidebar}
      nested={false}
      menuTitle={entry.item.text}
      actions={actions}
      onAction={(id) => {
        if (id === "start") props.onStart(entry);
        if (id === "remove") props.onRemove(entry);
        if (id === "remind-custom") props.onCustomRemind(entry);
        if (id === "remind-clear") props.onRemind(entry, null);
        if (!id.startsWith("remind:")) return;
        const at = presets.find((preset) => `remind:${preset.id}` === id)?.pick();
        if (at) props.onRemind(entry, at);
        else
          Dialog.alert(
            gt`Could not set the reminder`,
            gt`That time has passed. Choose another time.`,
          );
      }}
      onPress={() => {
        if (canStart) props.onStart(entry);
      }}
    >
      <View className={cn("self-start", props.sidebar ? "pt-0.5" : "pt-3")}>
        <SymbolView name="circle.dashed" size={18} tintColorClassName="accent-icon-muted" />
      </View>
      <View
        className={cn(
          "min-w-0 flex-1 gap-1",
          !props.sidebar && "border-b border-border-subtle py-2.5",
        )}
      >
        <View className="flex-row items-center gap-1.5">
          <Text className={cn("min-w-0 flex-1 text-base leading-5", foreground)} numberOfLines={3}>
            {entry.item.text}
          </Text>
          <Text className={cn("self-start pt-0.5 text-2xs tabular-nums", muted)}>
            <RelativeTime timestamp={entry.item.createdAt} />
          </Text>
        </View>
        <View className="flex-row items-center gap-2">
          <Text className={cn("min-w-0 shrink text-xs", muted)} numberOfLines={1}>
            {props.projectTitle ?? gt`Project not found`}
          </Text>
          {reminderLabel === null ? null : (
            <View className="ml-auto flex-row items-center gap-1">
              <SymbolView
                name="alarm"
                size={11}
                tintColorClassName={due ? "accent-warning-foreground" : "accent-icon-muted"}
              />
              <Text
                className={cn("text-xs tabular-nums", due ? "text-warning-foreground" : muted)}
                numberOfLines={1}
              >
                {reminderLabel}
              </Text>
            </View>
          )}
        </View>
      </View>
    </StatusRowFrame>
  );
});

const StatusSubGroupRow = memo(function StatusSubGroupRow(props: {
  readonly card: StatusSubGroupCard;
  readonly column: StatusColumn;
  readonly expanded: boolean;
  readonly providerInstances: ReadonlyArray<ThreadRowProviderInstance | null>;
  readonly sidebar: boolean;
  readonly handlers: StatusRowHandlers;
}) {
  const gt = useGT();
  const { card, handlers } = props;
  const { foreground, muted } = rowColors(false, props.sidebar);
  const parentTitle = card.parent?.title ?? gt`Unknown thread`;
  const count = statusCardCount(card);
  const subsLabel = gt`${plural(
    { count },
    { one: part`${{ count }} sub`, other: part`${{ count }} subs` },
  )}`;
  const stoppable = props.column === "working" ? card.threads.filter(isStoppable) : [];
  const parent = card.parent;
  const actions: MenuAction[] = [
    ...(parent
      ? [{ id: "open-parent", title: gt`Open parent thread`, image: "arrow.up.right" }]
      : []),
    ...(stoppable.length > 0
      ? [
          {
            id: "stop",
            title: gt`${plural(
              { count: stoppable.length },
              {
                one: part`Stop ${{ count: stoppable.length }} sub`,
                other: part`Stop ${{ count: stoppable.length }} subs`,
              },
            )}`,
            image: "stop.fill",
          },
        ]
      : []),
  ];
  const latest = card.threads[0] ?? card.parent;
  const icons = props.providerInstances
    .filter((entry): entry is ThreadRowProviderInstance => entry !== null)
    .filter(
      (entry, index, all) =>
        all.findIndex((other) => other.displayName === entry.displayName) === index,
    )
    .slice(0, 4);
  return (
    <StatusRowFrame
      accessibilityLabel={gt`${{ title: parentTitle }}, ${{ subs: subsLabel }}`}
      accessibilityState={{ expanded: props.expanded }}
      selected={false}
      sidebar={props.sidebar}
      nested={false}
      menuTitle={parentTitle}
      actions={actions}
      onAction={(id) => {
        if (id === "open-parent" && parent) handlers.onOpen(parent);
        if (id === "stop") handlers.onStop(stoppable);
      }}
      onPress={() => handlers.onToggle(card)}
    >
      <View className={cn("self-start", props.sidebar ? "pt-0.5" : "pt-3")}>
        <SymbolView name="rectangle.stack" size={18} tintColorClassName="accent-icon-muted" />
      </View>
      <View
        className={cn(
          "min-w-0 flex-1 gap-1",
          !props.sidebar && "border-b border-border-subtle py-2.5",
        )}
      >
        <View className="flex-row items-center gap-1.5">
          <Text
            className={cn("min-w-0 shrink text-base leading-5 font-t3-medium", foreground)}
            numberOfLines={1}
          >
            {parentTitle}
          </Text>
          <Text className={cn("shrink-0 text-xs font-t3-bold", muted)}>{subsLabel}</Text>
          <View className="flex-1" />
          {latest ? (
            <Text className={cn("text-2xs tabular-nums", muted)}>
              <RelativeTime timestamp={activityTimestamp(latest)} />
            </Text>
          ) : null}
          <SymbolView
            name={props.expanded ? "chevron.down" : "chevron.right"}
            size={12}
            tintColorClassName="accent-icon-muted"
          />
        </View>
        {props.expanded ? null : (
          <View className="flex-row items-center gap-2">
            {icons.length > 0 ? (
              <View className="flex-row items-center gap-1">
                {icons.map((entry) => (
                  <ProviderInstanceIcon
                    key={entry.displayName}
                    provider={entry.driverKind}
                    displayName={entry.displayName}
                    accentColor={entry.accentColor}
                    showBadge={entry.showBadge}
                    size={13}
                  />
                ))}
              </View>
            ) : null}
            <Text className={cn("min-w-0 flex-1 text-xs", muted)} numberOfLines={1}>
              {card.threads.map((thread) => thread.title).join(" · ")}
            </Text>
            {card.unloadedFailedCount > 0 ? (
              <Text className="shrink-0 text-xs text-danger-foreground">
                {gt`${{ count: card.unloadedFailedCount }} failed`}
              </Text>
            ) : null}
          </View>
        )}
      </View>
    </StatusRowFrame>
  );
});
