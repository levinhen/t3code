import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  roomMemberStatusLabel,
  rosterFoldsMember,
} from "@t3tools/client-runtime/state/room-presentation";
import {
  type RoomMemberStatus,
  roomMemberStatus,
} from "@t3tools/client-runtime/state/room-timeline";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, TaskGroupId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { ROOM_DISPLAY_NAME_MAX_CHARS, type RoomMember, roomRunOwner } from "@t3tools/contracts/room";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { AsyncResult } from "effect/reactivity";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  roomDraftAtom,
  roomEnvironment,
  useRoom,
  useRoomMemberRuns,
  useRoomMemberShells,
} from "../../state/rooms";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import type { RoomParams } from "./room-navigation";
import { askInDraft, roomSpeakers, type RoomSpeaker } from "./room-logic";
import { RoomAvatar, roomNameClassName } from "./RoomSpeakerParts";

const NO_PROVIDERS: ReadonlyArray<never> = [];

const STATUS_DOT: Record<RoomMemberStatus, string> = {
  idle: "bg-foreground-tertiary",
  working: "bg-primary",
  "working-private": "bg-foreground-muted",
  queued: "bg-primary",
  "needs-approval": "bg-warning",
  asking: "bg-warning",
  failed: "bg-danger",
};

interface RosterEntry {
  readonly member: RoomMember;
  readonly shell: EnvironmentThreadShell | null;
  readonly speaker: RoomSpeaker;
  readonly status: RoomMemberStatus;
}

/** The room's members: what each works on and is doing now, with a way into its thread. */
export function RoomMembersSheet({ route }: StaticScreenProps<RoomParams>) {
  const environmentId = EnvironmentId.make(String(route.params.environmentId));
  const roomId = TaskGroupId.make(String(route.params.taskGroupId));
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const result = useRoom(environmentId, roomId);
  const room = AsyncResult.isSuccess(result) ? result.value : null;
  const members = room?.members ?? [];
  const memberIds = members.map((member) => member.threadId);
  const shells = useRoomMemberShells(environmentId, memberIds);
  const followedRuns = useRoomMemberRuns(environmentId, memberIds);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? NO_PROVIDERS;
  const canOperate =
    useEnvironmentScope(environmentId, AuthOrchestrationOperateScope) &&
    room?.state.status === "open";
  const [settledOpen, setSettledOpen] = useState(false);
  const updateMember = useAtomCommand(roomEnvironment.updateMember, "room member");
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, "stop room work");

  const speakers = roomSpeakers({ members, threads: shells, providers });
  const deliveries = (room?.deliveries ?? []).map((delivery) => ({ ...delivery, roomId }));
  const roster: ReadonlyArray<RosterEntry> = members.map((member, index) => {
    const shell = shells[index] ?? null;
    const activeRunId = shell?.runtime?.activeRunId ?? null;
    const runs = followedRuns.find((entry) => entry.threadId === member.threadId)?.runs ?? null;
    return {
      member,
      shell,
      speaker: speakers[index]!,
      status: roomMemberStatus({
        status: shell === null ? null : (shell.runtime?.status ?? "idle"),
        activeRunId,
        pendingApproval: shell?.hasPendingApprovals === true,
        pendingQuestion: shell?.hasPendingUserInput === true,
        activeRunForRoom:
          activeRunId !== null &&
          runs !== null &&
          roomRunOwner(runs, deliveries, activeRunId)?.roomId === roomId,
      }),
    };
  });
  const folded = (entry: RosterEntry) =>
    rosterFoldsMember(entry.shell?.settledOverride === "settled", entry.status);
  const shown = roster.filter((entry) => !folded(entry));
  const settled = roster.filter(folded);

  const openThread = (threadId: ThreadId) => {
    void Haptics.selectionAsync();
    // Replace this sheet so Back from the thread returns to the room.
    navigation.dispatch(StackActions.replace("Thread", { environmentId, threadId }));
  };
  const rename = (entry: RosterEntry) =>
    Dialog.prompt({
      title: gt({ context: "give a room member a name of your own" })`Rename`,
      message: gt`Leave it empty to name it by its model. Its handle @${{ handle: entry.member.handle }} stays the same.`,
      placeholder: gt`Name`,
      initialValue: entry.member.displayName ?? "",
      confirmText: gt`Save`,
      onConfirm: (value) => {
        const trimmed = value.trim().slice(0, ROOM_DISPLAY_NAME_MAX_CHARS);
        const displayName = trimmed === "" ? null : trimmed;
        if (displayName === entry.member.displayName) return;
        void updateMember({
          environmentId,
          input: {
            roomId,
            threadId: entry.member.threadId,
            action: { type: "rename", displayName },
          },
        });
      },
    });
  const mention = (handle: string) => {
    const draft = roomDraftAtom(environmentId, roomId);
    appAtomRegistry.set(draft, askInDraft(appAtomRegistry.get(draft), handle));
    navigation.goBack();
  };
  const onAction = (entry: RosterEntry, action: string) => {
    const { threadId } = entry.member;
    if (action === "open") openThread(threadId);
    else if (action === "mention") mention(entry.member.handle);
    else if (action === "rename") rename(entry);
    else if (action === "mute" || action === "unmute") {
      void updateMember({ environmentId, input: { roomId, threadId, action: { type: action } } });
    } else if (action === "stop") void interruptTurn({ environmentId, input: { threadId } });
  };
  const row = (entry: RosterEntry) => (
    <MemberRow
      key={entry.member.threadId}
      entry={entry}
      canOperate={canOperate}
      onOpen={() => openThread(entry.member.threadId)}
      onAction={(action) => onAction(entry, action)}
    />
  );

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt`Members`} onClose={() => navigation.goBack()} />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="px-5"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          {room === null ? (
            <Text className="pt-6 text-center text-sm text-foreground-muted">
              <T>Loading the notice board…</T>
            </Text>
          ) : shown.length === 0 && settled.length === 0 ? (
            <Text className="pt-6 text-center text-sm text-foreground-muted">
              <T>No members yet. Move a thread into this task group to add it.</T>
            </Text>
          ) : (
            shown.map(row)
          )}
          {settled.length === 0 ? null : (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: settledOpen }}
                onPress={() => setSettledOpen((current) => !current)}
                className="flex-row items-center gap-2 py-3 active:opacity-60"
              >
                <SymbolView
                  name={settledOpen ? "chevron.down" : "chevron.right"}
                  size={11}
                  tintColorClassName="accent-icon-muted"
                />
                <Text className="text-sm font-t3-medium text-foreground-secondary">
                  {gt({ context: "sidebar section" })`Settled`}
                </Text>
                <Text className="text-xs tabular-nums text-foreground-muted">
                  {String(settled.length)}
                </Text>
              </Pressable>
              {settledOpen ? settled.map(row) : null}
            </>
          )}
          <Text className="pt-4 text-xs text-foreground-muted">
            <T>You can ask anyone; members see only what is posted here.</T>
          </Text>
        </ScrollView>
      </ScreenContent>
    </View>
  );
}

function MemberRow(props: {
  readonly entry: RosterEntry;
  readonly canOperate: boolean;
  readonly onOpen: () => void;
  readonly onAction: (action: string) => void;
}) {
  const { member, shell, speaker, status } = props.entry;
  const gt = useGT();
  const m = useMessages();
  const workspace =
    shell === null
      ? null
      : shell.worktreePath === null
        ? gt`project checkout`
        : gt`worktree ${{
            branch: shell.branch ?? shell.worktreePath.split("/").at(-1) ?? shell.worktreePath,
          }}`;
  const details = [
    `@${member.handle}`,
    workspace,
    shell === null ? null : shell.interactionMode === "plan" ? gt`read-only` : gt`writer`,
  ]
    .filter((part) => part !== null)
    .join(" · ");
  const actions = [
    { id: "open", title: gt`Open thread` },
    ...(props.canOperate
      ? [
          {
            id: "mention",
            title: gt({ context: "add a room member to the message being written" })`Mention`,
          },
          {
            id: "rename",
            title: gt({ context: "give a room member a name of your own" })`Rename`,
          },
          member.mutedAt === null
            ? { id: "mute", title: gt`Mute in broadcasts` }
            : { id: "unmute", title: gt`Unmute` },
          ...(status === "working" ? [{ id: "stop", title: gt`Stop its reply` }] : []),
        ]
      : []),
  ];
  return (
    <View className="flex-row items-center gap-2 border-b border-border-subtle">
      <Pressable
        accessibilityRole="link"
        accessibilityHint={gt`Opens this member's thread`}
        onPress={props.onOpen}
        className="min-w-0 flex-1 flex-row gap-3 py-3 active:opacity-70"
      >
        <View>
          <RoomAvatar speaker={speaker} size={32} />
          <View
            className={cn(
              "absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-sheet",
              STATUS_DOT[status],
            )}
          />
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center gap-1.5">
            <Text
              numberOfLines={1}
              className={cn("shrink text-base font-t3-medium", roomNameClassName(speaker))}
            >
              {speaker.name}
            </Text>
            {member.mutedAt === null ? null : (
              <Text className="text-xs text-foreground-muted">
                {gt({ context: "a room member that broadcasts do not wake" })`Muted`}
              </Text>
            )}
          </View>
          {speaker.title === null ? null : (
            <Text numberOfLines={2} className="text-sm text-foreground">
              {speaker.title}
            </Text>
          )}
          <Text numberOfLines={1} className="text-xs text-foreground-muted">
            {details}
          </Text>
          <Text className="text-xs text-foreground-secondary">
            {roomMemberStatusLabel(status, m)}
          </Text>
        </View>
      </Pressable>
      <Menu
        accessible
        accessibilityRole="button"
        accessibilityLabel={gt`Actions for @${{ handle: member.handle }}`}
        title={speaker.name}
        actions={actions}
        onPressAction={({ nativeEvent }) => props.onAction(nativeEvent.event)}
      >
        <ControlPill
          icon="ellipsis"
          accessibilityLabel={gt`Actions for @${{ handle: member.handle }}`}
        />
      </Menu>
    </View>
  );
}
