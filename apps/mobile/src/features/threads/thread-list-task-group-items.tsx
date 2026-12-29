import { useAtomValue } from "@effect/atom-react";
import type { SnoozePreset } from "@t3tools/client-runtime/state/thread-settled";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { TaskGroupColor } from "@t3tools/contracts/orchestrationTaskGroup";
import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import type { MenuAction } from "@react-native-menu/menu";
import { useNavigation } from "@react-navigation/native";
import { msg, part, plural, useGT, useMessages, type Msg } from "gt-react-native";
import { memo, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import type { EnvironmentTaskGroupShell } from "../../state/taskGroups";
import { openRoom } from "../rooms/room-navigation";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import {
  completeTaskGroup,
  ungroupTaskGroup,
  regenerateTaskGroupTitle,
  renameTaskGroup,
  restoreTaskGroup,
  setTaskGroupColor,
  setTaskGroupPinned,
} from "./taskGroupActions";
import { setTaskGroupCollapsed, setTaskGroupSettledExpanded } from "./thread-list-task-group-ui";
import { resolveThreadListSnoozeMenuSelection, resolveThreadListSnoozePresets } from "./threadList";
import type {
  ThreadListCompletedTaskGroupsItem,
  ThreadListTaskGroupDot,
  ThreadListTaskGroupHeaderItem,
  ThreadListTaskGroupListItem,
  ThreadListTaskGroupSettledItem,
} from "./threadListTaskGroupItems";
import type { TaskGroupSnoozeHandlers } from "./useTaskGroupSnooze";

type Pane = "screen" | "sidebar";

// Literal class names so the stylesheet keeps them; the same 500 tones as project icon colours.
const COLORS: Record<TaskGroupColor, { chip: string; mark: string; label: Msg | string }> = {
  slate: {
    chip: "bg-slate-500/15",
    mark: "bg-slate-500",
    label: msg({ context: "colour name, project icon colour" })`Gray`,
  },
  blue: {
    chip: "bg-blue-500/15",
    mark: "bg-blue-500",
    label: msg({ context: "colour name, project icon colour" })`Blue`,
  },
  cyan: {
    chip: "bg-cyan-500/15",
    mark: "bg-cyan-500",
    label: msg({ context: "colour name, project icon colour" })`Cyan`,
  },
  green: {
    chip: "bg-green-500/15",
    mark: "bg-green-500",
    label: msg({ context: "colour name, project icon colour" })`Green`,
  },
  amber: {
    chip: "bg-amber-500/15",
    mark: "bg-amber-500",
    label: msg({ context: "colour name, project icon colour" })`Yellow`,
  },
  orange: {
    chip: "bg-orange-500/15",
    mark: "bg-orange-500",
    label: msg({ context: "colour name, project icon colour" })`Orange`,
  },
  pink: {
    chip: "bg-pink-500/15",
    mark: "bg-pink-500",
    label: msg({ context: "colour name, project icon colour" })`Pink`,
  },
  purple: {
    chip: "bg-purple-500/15",
    mark: "bg-purple-500",
    label: msg({ context: "colour name, project icon colour" })`Purple`,
  },
};

const DOTS: Record<ThreadListTaskGroupDot, { className: string; label: Msg | string }> = {
  attention: {
    className: "bg-warning-foreground",
    label: msg({ context: "task group status, some of its threads wait for the user" })`needs you`,
  },
  failed: {
    className: "bg-danger-foreground",
    label: msg({ context: "task group status, one of its threads failed" })`failed`,
  },
  working: {
    className: "bg-adaptive-sky-600-400",
    label: msg({ context: "task group status, some of its threads are working" })`working`,
  },
};

const mutedText = (pane: Pane) =>
  pane === "sidebar" ? "text-drawer-foreground-muted" : "text-foreground-muted";
const mutedTint = (pane: Pane) =>
  pane === "sidebar" ? "accent-drawer-foreground-muted" : "accent-foreground-muted";

/** A list row, set on its task group's coloured rail when it is a member. */
export function withTaskGroupRail(
  color: TaskGroupColor | undefined,
  pane: Pane,
  row: ReactNode,
): ReactNode {
  return color === undefined ? (
    row
  ) : (
    <TaskGroupMemberRail color={color} pane={pane}>
      {row}
    </TaskGroupMemberRail>
  );
}

function TaskGroupMemberRail(props: {
  readonly color: TaskGroupColor | undefined;
  readonly pane: Pane;
  readonly children: ReactNode;
}) {
  if (props.color === undefined) return <>{props.children}</>;
  return (
    <View className="flex-row">
      <View
        className={cn(
          "my-1 w-[3px] rounded-full opacity-70",
          COLORS[props.color].mark,
          props.pane === "sidebar" ? "ml-2" : "ml-4",
        )}
      />
      <View className="min-w-0 flex-1">{props.children}</View>
    </View>
  );
}

export function ThreadListTaskGroupItemView(props: {
  readonly item: ThreadListTaskGroupListItem;
  readonly pane: Pane;
  readonly snooze: TaskGroupSnoozeHandlers;
}) {
  switch (props.item.type) {
    case "v2-task-group":
      return <TaskGroupHeaderRow item={props.item} pane={props.pane} snooze={props.snooze} />;
    case "v2-task-group-settled":
      return <TaskGroupSettledFoldRow item={props.item} pane={props.pane} />;
    case "v2-task-groups-completed":
      return <CompletedTaskGroupsRow item={props.item} pane={props.pane} />;
  }
}

function groupMenuActions(
  group: EnvironmentTaskGroupShell,
  gt: ReturnType<typeof useGT>,
  resolve: ReturnType<typeof useMessages>,
  // Null where the server cannot snooze.
  snooze: { readonly snoozed: boolean; readonly presets: ReadonlyArray<SnoozePreset> } | null,
): MenuAction[] {
  return [
    ...(group.room == null
      ? []
      : [{ id: "room", title: gt`Open notice board`, image: "megaphone" }]),
    { id: "rename", title: gt`Rename task group`, image: "square.and.pencil" },
    { id: "regenerate", title: gt`Regenerate name`, image: "arrow.clockwise" },
    {
      id: "color",
      title: gt({ context: "submenu, task group colour" })`Color`,
      image: "paintbrush",
      subactions: TaskGroupColor.literals.map((color) => ({
        id: `color:${color}`,
        title: resolve(COLORS[color].label),
        state: group.color === color ? ("on" as const) : ("off" as const),
      })),
    },
    group.pinnedAt === null
      ? { id: "pin", title: gt`Pin task group`, image: "pin" }
      : { id: "unpin", title: gt`Unpin task group`, image: "pin.slash" },
    ...(snooze === null
      ? []
      : snooze.snoozed
        ? [{ id: "wake", title: gt`Wake task group`, image: "clock" }]
        : [
            {
              id: "snooze",
              title: gt`Snooze task group`,
              image: "clock",
              subactions: [
                ...snooze.presets.map((preset) => ({
                  id: `snooze:${preset.id}`,
                  title: preset.label,
                  subtitle: preset.whenLabel,
                })),
                { id: "snooze:custom", title: gt({ context: "custom snooze time" })`Custom…` },
              ],
            },
          ]),
    {
      id: "complete",
      title: gt`Complete task group`,
      subtitle: gt`Settles threads, deletes the folder`,
      image: "checkmark.circle",
    },
    {
      id: "ungroup",
      title: gt`Ungroup threads`,
      subtitle: gt`Deletes the shared folder`,
      image: "trash",
      attributes: { destructive: true },
    },
  ];
}

function runGroupMenuAction(
  group: EnvironmentTaskGroupShell,
  event: string,
  navigation: Parameters<typeof openRoom>[0],
  resolve: ReturnType<typeof useMessages>,
  snooze: {
    readonly handlers: TaskGroupSnoozeHandlers;
    readonly presets: ReadonlyArray<SnoozePreset>;
    readonly presetSettings: ReadonlyArray<SnoozePresetSetting> | undefined;
    readonly openCustom: () => void;
  },
) {
  if (event === "room") return openRoom(navigation, group.environmentId, group.id);
  if (event === "wake") return snooze.handlers.wake(group);
  if (event === "snooze:custom") return snooze.openCustom();
  const selection = resolveThreadListSnoozeMenuSelection({
    event,
    displayedPresets: snooze.presets,
    now: new Date(),
    presets: snooze.presetSettings,
    resolve,
  });
  if (selection._tag === "selected") {
    return snooze.handlers.snooze(group, selection.preset.snoozedUntil);
  }
  if (selection._tag === "expired") {
    return Dialog.alert(
      resolve(msg("Could not snooze thread")),
      resolve(msg("That snooze time has passed. Choose another time.")),
    );
  }
  const color = TaskGroupColor.literals.find((candidate) => event === `color:${candidate}`);
  if (color !== undefined) return setTaskGroupColor(group, color);
  if (event === "rename") return renameTaskGroup(group, resolve);
  if (event === "regenerate") return regenerateTaskGroupTitle(group);
  if (event === "pin" || event === "unpin") return setTaskGroupPinned(group, event === "pin");
  if (event === "complete") return completeTaskGroup(group);
  if (event === "ungroup") return ungroupTaskGroup(group);
}

const TaskGroupHeaderRow = memo(function TaskGroupHeaderRow(props: {
  readonly item: ThreadListTaskGroupHeaderItem;
  readonly pane: Pane;
  readonly snooze: TaskGroupSnoozeHandlers;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigation = useNavigation();
  const { group, collapsed, memberCount, dot, groupKey, snoozed } = props.item;
  const canOperate = useEnvironmentScope(group.environmentId, AuthOrchestrationOperateScope);
  const snoozeSupported = useAtomValue(threadListEnvironmentsAtom, (environments) =>
    environments.snoozeEnvironmentIds.has(group.environmentId),
  );
  const presetSettings = useAtomValue(threadListEnvironmentsAtom, (environments) =>
    environments.snoozePresetsByEnvironmentId.get(group.environmentId),
  );
  // The menu's preset times follow the clock only while the menu can offer them.
  const nowMinuteMs = useNowMinuteMs(canOperate && snoozeSupported && !snoozed);
  const presets =
    canOperate && snoozeSupported && !snoozed
      ? resolveThreadListSnoozePresets(
          {
            secondary: "snooze",
            now: new Date(nowMinuteMs).toISOString(),
            presets: presetSettings,
          },
          resolve,
        )
      : [];
  const [customSnoozeOpen, setCustomSnoozeOpen] = useState(false);
  const colors = COLORS[group.color];
  const actions = canOperate
    ? groupMenuActions(group, gt, resolve, snoozeSupported ? { snoozed, presets } : null)
    : [];
  const onPressAction = ({ nativeEvent }: { readonly nativeEvent: { readonly event: string } }) =>
    runGroupMenuAction(group, nativeEvent.event, navigation, resolve, {
      handlers: props.snooze,
      presets,
      presetSettings,
      openCustom: () => setCustomSnoozeOpen(true),
    });
  const countLabel = gt`${plural(
    { count: memberCount },
    { one: part`${{ count: memberCount }} thread`, other: part`${{ count: memberCount }} threads` },
  )}`;
  const header = (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: !collapsed }}
      accessibilityLabel={[group.title, countLabel, dot === null ? null : resolve(DOTS[dot].label)]
        .filter((segment) => segment !== null)
        .join(", ")}
      accessibilityHint={collapsed ? gt`Shows the group's threads` : gt`Hides the group's threads`}
      onPress={() => setTaskGroupCollapsed(groupKey, !collapsed)}
      className="min-h-11 flex-1 flex-row items-center gap-2 py-1"
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <SymbolView
        name="chevron.down"
        size={11}
        tintColorClassName={mutedTint(props.pane)}
        type="monochrome"
        style={{ transform: [{ rotate: collapsed ? "-90deg" : "0deg" }] }}
      />
      <View
        className={cn(
          "min-w-0 shrink flex-row items-center gap-1.5 rounded-md px-2 py-1",
          colors.chip,
        )}
      >
        <View className={cn("size-2 rounded-full", colors.mark)} />
        <Text
          className={cn(
            "shrink text-sm font-t3-medium",
            props.pane === "sidebar" ? "text-drawer-foreground" : "text-foreground",
          )}
          numberOfLines={1}
        >
          {group.title}
        </Text>
      </View>
      {group.pinnedAt === null ? null : (
        <SymbolView
          name="pin"
          size={11}
          tintColorClassName={mutedTint(props.pane)}
          type="monochrome"
        />
      )}
      {dot === null ? null : <View className={cn("size-1.5 rounded-full", DOTS[dot].className)} />}
      <View className="flex-1" />
      <Text className={cn("text-xs tabular-nums", mutedText(props.pane))}>{memberCount}</Text>
    </Pressable>
  );
  return (
    <View className={cn("mt-3 flex-row items-center", props.pane === "sidebar" ? "px-2" : "px-4")}>
      {actions.length === 0 ? (
        header
      ) : (
        <Menu
          accessibilityLabel={group.title}
          actions={actions}
          onPressAction={onPressAction}
          shouldOpenOnLongPress
          style={{ flex: 1 }}
        >
          {header}
        </Menu>
      )}
      {actions.length === 0 ? null : (
        <Menu title={group.title} actions={actions} onPressAction={onPressAction}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Task group actions`}
            className="size-11 items-center justify-center"
            style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
          >
            <SymbolView
              name="ellipsis"
              size={15}
              tintColorClassName={mutedTint(props.pane)}
              type="monochrome"
            />
          </Pressable>
        </Menu>
      )}
      {customSnoozeOpen ? (
        <CustomSnoozeSheet
          onClose={() => setCustomSnoozeOpen(false)}
          onSnooze={(snoozedUntil) => {
            setCustomSnoozeOpen(false);
            props.snooze.snooze(group, snoozedUntil);
          }}
        />
      ) : null}
    </View>
  );
});

const TaskGroupSettledFoldRow = memo(function TaskGroupSettledFoldRow(props: {
  readonly item: ThreadListTaskGroupSettledItem;
  readonly pane: Pane;
}) {
  const gt = useGT();
  const { count, expanded, groupKey, color } = props.item;
  return (
    <TaskGroupMemberRail color={color} pane={props.pane}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={gt`${plural(
          { count },
          { one: part`${{ count }} settled thread`, other: part`${{ count }} settled threads` },
        )}`}
        onPress={() => setTaskGroupSettledExpanded(groupKey, !expanded)}
        className={cn(
          "min-h-9 flex-row items-center gap-2",
          props.pane === "sidebar" ? "px-3" : "px-4",
        )}
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        <Text className={cn("text-xs font-t3-medium", mutedText(props.pane))}>
          {gt({ context: "thread list section" })`Settled`}
        </Text>
        <Text className={cn("text-xs tabular-nums", mutedText(props.pane))}>{count}</Text>
        <SymbolView
          name="chevron.down"
          size={10}
          tintColorClassName={mutedTint(props.pane)}
          type="monochrome"
          style={{ transform: [{ rotate: expanded ? "180deg" : "0deg" }] }}
        />
      </Pressable>
    </TaskGroupMemberRail>
  );
});

const CompletedTaskGroupsRow = memo(function CompletedTaskGroupsRow(props: {
  readonly item: ThreadListCompletedTaskGroupsItem;
  readonly pane: Pane;
}) {
  const gt = useGT();
  const m = useMessages();
  const { groups } = props.item;
  const groupKeyOf = (group: EnvironmentTaskGroupShell) => `${group.environmentId}:${group.id}`;
  const actions: MenuAction[] = groups.map((group) => ({
    id: groupKeyOf(group),
    title: group.title,
    subactions: [
      {
        id: `restore:${groupKeyOf(group)}`,
        title: gt`Restore task group`,
        image: "arrow.uturn.backward",
      },
      {
        id: `ungroup:${groupKeyOf(group)}`,
        title: gt`Ungroup threads`,
        image: "trash",
        attributes: { destructive: true },
      },
    ],
  }));
  const onPressAction = ({ nativeEvent }: { readonly nativeEvent: { readonly event: string } }) => {
    const [action, ...rest] = nativeEvent.event.split(":");
    const key = rest.join(":");
    const group = groups.find((candidate) => groupKeyOf(candidate) === key);
    if (group === undefined) return;
    if (!readEnvironmentScope(group.environmentId, AuthOrchestrationOperateScope)) {
      Dialog.alert(
        m(msg("Could not update task group")),
        m(msg("This connection cannot change task groups.")),
      );
      return;
    }
    if (action === "restore") restoreTaskGroup(group);
    if (action === "ungroup") ungroupTaskGroup(group);
  };
  return (
    <View className={cn("mt-4", props.pane === "sidebar" ? "px-2" : "px-4")}>
      <Menu title={gt`Completed tasks`} actions={actions} onPressAction={onPressAction}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Completed tasks, ${{ count: groups.length }}`}
          accessibilityHint={gt`Restore or ungroup a completed task group`}
          className="min-h-11 flex-row items-center gap-2"
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          <SymbolView
            name="checkmark.circle"
            size={13}
            tintColorClassName={mutedTint(props.pane)}
            type="monochrome"
          />
          <Text className={cn("text-xs font-t3-medium", mutedText(props.pane))}>
            {gt`Completed tasks`}
          </Text>
          <Text className={cn("text-xs tabular-nums", mutedText(props.pane))}>{groups.length}</Text>
          <View className="flex-1" />
          <SymbolView
            name="chevron.right"
            size={10}
            tintColorClassName={mutedTint(props.pane)}
            type="monochrome"
          />
        </Pressable>
      </Menu>
    </View>
  );
});
