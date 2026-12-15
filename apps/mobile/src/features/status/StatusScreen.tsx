import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { useNavigation } from "@react-navigation/native";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  buildStatusBoard,
  STATUS_COLUMNS,
  statusCardCount,
  type StatusBoard,
  type StatusCard,
  type StatusColumn,
  type StatusSubGroupCard,
  type StatusThreadCard,
} from "@t3tools/client-runtime/state/status-board";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { MenuAction } from "@react-native-menu/menu";
import { msg, part, plural, useGT, useMessages, type Msg } from "gt-react-native";
import { memo, use, useEffect, useState, type ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { ProviderInstanceIcon } from "../../components/ProviderIcon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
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
import { useProjects } from "../../state/entities";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { environmentThreadShells, threadEnvironment, threadFamilies } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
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
import { ThreadRowStatus, threadRowStatusLabel } from "../threads/thread-list-v2-items";
import {
  selectedThreadRowColors,
  THREAD_LIST_V2_SIDEBAR_ROW_CONTAINER_STYLE,
  THREAD_LIST_V2_SIDEBAR_ROW_STYLE,
} from "../threads/thread-list-v2-row-appearance";
import {
  useThreadRowProviderInstanceResolver,
  type ThreadRowProviderInstance,
} from "../threads/thread-provider-instance";
import { resolveThreadListV2RowStatus, threadHasUnseenCompletion } from "../threads/threadListV2";

const COLUMN_TITLES: Readonly<Record<StatusColumn, string | Msg>> = {
  attention: msg({ context: "status board column: threads waiting on the user" })`Needs you`,
  working: msg({ context: "status board column: threads at work" })`In progress`,
  done: msg({ context: "status board column: finished threads not yet read" })`Just finished`,
  idle: msg({ context: "status board column: threads with nothing going on" })`Idle`,
};

const COLUMN_TINT: Readonly<Record<StatusColumn, string>> = {
  attention: "accent-warning-foreground",
  working: "accent-adaptive-sky-600-400",
  done: "accent-adaptive-emerald-700-300",
  idle: "accent-foreground-muted",
};

type StatusItem =
  | {
      readonly kind: "header";
      readonly key: string;
      readonly column: StatusColumn;
      readonly count: number;
    }
  | { readonly kind: "empty"; readonly key: string }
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
}

/** A turn Stop can interrupt. */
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
      now: new Date(nowMs).toISOString(),
    }),
    query,
  );
  const projectTitles = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project.title] as const),
  );
  const items: StatusItem[] = [];
  for (const column of STATUS_COLUMNS) {
    const cards = board[column];
    items.push({
      kind: "header",
      key: `header:${column}`,
      column,
      count: cards.reduce((total, card) => total + statusCardCount(card), 0),
    });
    if (cards.length === 0) items.push({ kind: "empty", key: `empty:${column}` });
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

  const handlers: StatusRowHandlers = {
    onOpen: (thread) =>
      selectDetail({
        name: "Thread",
        params: { environmentId: String(thread.environmentId), threadId: String(thread.id) },
      }),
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
            case "header":
              return (
                <View className="flex-row items-center gap-2 px-4 pt-5 pb-1.5">
                  <SymbolView
                    name="circle.fill"
                    size={8}
                    tintColorClassName={COLUMN_TINT[item.column]}
                  />
                  <Text
                    accessibilityRole="header"
                    className={cn(
                      "text-sm font-t3-bold",
                      sidebar ? "text-drawer-foreground" : "text-foreground",
                    )}
                  >
                    {m(COLUMN_TITLES[item.column])}
                  </Text>
                  <Text
                    className={cn(
                      "text-sm tabular-nums",
                      sidebar ? "text-drawer-foreground-muted" : "text-foreground-muted",
                    )}
                  >
                    {item.count}
                  </Text>
                </View>
              );
            case "empty":
              return (
                <Text
                  className={cn(
                    "px-4 pb-2 text-sm",
                    sidebar ? "text-drawer-foreground-muted" : "text-foreground-muted",
                  )}
                >
                  {gt({ context: "empty status board column" })`Nothing here`}
                </Text>
              );
            case "thread":
              return (
                <StatusThreadRow
                  thread={item.card.thread}
                  parent={item.card.parent}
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
      style={props.sidebar ? THREAD_LIST_V2_SIDEBAR_ROW_STYLE : undefined}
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
    <View style={props.sidebar ? THREAD_LIST_V2_SIDEBAR_ROW_CONTAINER_STYLE : undefined}>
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
  const { thread, handlers } = props;
  const { foreground, muted } = rowColors(props.selected, props.sidebar);
  const status = resolveThreadListV2RowStatus(thread);
  const statusLabel = threadRowStatusLabel(status, {
    goalActive: thread.goal?.status === "active",
    unread: status === "ready" && threadHasUnseenCompletion(thread),
  });
  const canStop = props.column === "working" && isStoppable(thread);
  const canSettle =
    props.parent === null &&
    !props.nested &&
    props.column !== "working" &&
    thread.settledOverride !== "settled";
  const actions: MenuAction[] = [
    ...(canStop ? [{ id: "stop", title: gt`Stop`, image: "stop.fill" }] : []),
    ...(canSettle ? [{ id: "settle", title: gt`Settle`, image: "checkmark.circle" }] : []),
  ];
  const subtitle = props.nested
    ? null
    : props.parent !== null
      ? `↳ ${props.parent.title}`
      : props.projectTitle;
  return (
    <StatusRowFrame
      accessibilityLabel={[
        thread.title,
        statusLabel?.label == null ? null : m(statusLabel.label),
        subtitle,
      ]
        .filter((part) => part !== null)
        .join(", ")}
      selected={props.selected}
      sidebar={props.sidebar}
      nested={props.nested}
      menuTitle={thread.title}
      actions={actions}
      onAction={(id) => {
        if (id === "stop") handlers.onStop([thread]);
        if (id === "settle") handlers.onSettle(thread);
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
        {statusLabel || subtitle ? (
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
          </View>
        ) : null}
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
