import { useAtom, useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { roomSpeakerLabel } from "@t3tools/client-runtime/state/room-presentation";
import {
  buildRoomTimeline,
  type RoomMemberRuns,
} from "@t3tools/client-runtime/state/room-timeline";
import {
  hasStoppableRoomWork,
  mergeRoomHistory,
  type RoomViewState,
} from "@t3tools/client-runtime/state/rooms";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, TaskGroupId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type RoomControlAction, type RoomHistoryResult, type RoomMessage, RoomMessageId } from "@t3tools/contracts/room";
import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import { AsyncResult } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { KeyboardAvoidingView, useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { uuidv4 } from "../../lib/uuid";
import {
  refreshRoom,
  roomDraftAtom,
  roomEnvironment,
  useRoom,
  useRoomMemberRuns,
  useRoomMemberShells,
  useRoomTaskGroup,
} from "../../state/rooms";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { RoomComposer, type RoomComposerReply } from "./RoomComposer";
import type { RoomParams } from "./room-navigation";
import { roomSpeakers, type RoomSpeaker } from "./room-logic";
import { RoomTimeline, type RoomTimelineContext } from "./RoomTimeline";

const NO_PROVIDERS: ReadonlyArray<never> = [];

/** A task group's room: its notice, its members' messages and runs on one timeline, and a composer. */
export function RoomRouteScreen({ route }: StaticScreenProps<RoomParams>) {
  const environmentId = EnvironmentId.make(String(route.params.environmentId));
  const roomId = TaskGroupId.make(String(route.params.taskGroupId));
  return (
    <RoomScreen key={`${environmentId}:${roomId}`} environmentId={environmentId} roomId={roomId} />
  );
}

function RoomScreen(props: {
  readonly environmentId: EnvironmentId;
  readonly roomId: TaskGroupId;
}) {
  const { environmentId, roomId } = props;
  const gt = useGT();
  const navigation = useNavigation();
  const result = useRoom(environmentId, roomId);
  const group = useRoomTaskGroup(environmentId, roomId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const roomsEnabled = settings?.roomsEnabled === true;
  const openRoom = useAtomCommand(roomEnvironment.open, { reportFailure: false });
  const [opening, setOpening] = useState(false);
  const title = group?.title ?? gt`Notice board`;
  const goBack = () => {
    if (navigation.canGoBack()) navigation.goBack();
  };

  if (AsyncResult.isSuccess(result)) {
    return (
      <LoadedRoom
        environmentId={environmentId}
        roomId={roomId}
        title={title}
        room={result.value}
        canOperate={canOperate}
        onBack={goBack}
      />
    );
  }
  const turnOn = async () => {
    setOpening(true);
    const opened = await openRoom({ environmentId, input: { roomId } });
    setOpening(false);
    if (opened._tag === "Success") refreshRoom(environmentId, roomId);
  };
  return (
    <View className="flex-1 bg-screen">
      <AppBar title={title} onBack={goBack} />
      {AsyncResult.isFailure(result) ? (
        <EmptyState
          variant="plain"
          title={gt`The notice board is off for this task group`}
          detail={
            roomsEnabled
              ? gt`Turn it on to give its threads one notice they all read, and a place to talk to each other and to you.`
              : gt`Turn on Notice board in Settings → Threads on this server first.`
          }
          {...(roomsEnabled && canOperate && !opening
            ? { actionLabel: gt`Turn on notice board`, onAction: () => void turnOn() }
            : {})}
        />
      ) : (
        <EmptyState
          variant="plain"
          title={gt`Loading the notice board…`}
          detail={gt`One moment.`}
        />
      )}
    </View>
  );
}

function LoadedRoom(props: {
  readonly environmentId: EnvironmentId;
  readonly roomId: TaskGroupId;
  readonly title: string;
  readonly room: RoomViewState;
  readonly canOperate: boolean;
  readonly onBack: () => void;
}) {
  const { environmentId, roomId } = props;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const keyboardVisible = useKeyboardState((state) => state.isVisible);
  const bottomInset = keyboardVisible ? 8 : Math.max(insets.bottom, 12);
  const [composerHeight, setComposerHeight] = useState(96);
  const [older, setOlder] = useState<ReadonlyArray<RoomHistoryResult>>([]);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [reply, setReply] = useState<RoomComposerReply | null>(null);
  const [noticeExpanded, setNoticeExpanded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useAtom(roomDraftAtom(environmentId, roomId));
  const room = older.reduce(mergeRoomHistory, props.room);
  const { state } = room;
  const open = state.status === "open";
  const canWrite = props.canOperate && open;

  const memberIds = room.members.map((member) => member.threadId);
  const shells = useRoomMemberShells(environmentId, memberIds);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? NO_PROVIDERS;
  const speakers = roomSpeakers({ members: room.members, threads: shells, providers });
  const followedRuns = useRoomMemberRuns(environmentId, memberIds);
  const memberRuns: ReadonlyArray<RoomMemberRuns> = room.members.flatMap((member) => {
    const runs = followedRuns.find((entry) => entry.threadId === member.threadId)?.runs ?? null;
    return runs === null
      ? []
      : [{ threadId: member.threadId, handle: member.handle, runs, joinedAt: member.joinedAt }];
  });
  const timeline = buildRoomTimeline({ room, memberRuns });

  const post = useAtomCommand(roomEnvironment.post, { reportFailure: false });
  const control = useAtomCommand(roomEnvironment.control, { reportFailure: false });
  const updateMember = useAtomCommand(roomEnvironment.updateMember, { reportFailure: false });
  const setNotice = useAtomCommand(roomEnvironment.setNotice, { reportFailure: false });
  const openRoom = useAtomCommand(roomEnvironment.open, { reportFailure: false });
  const closeRoom = useAtomCommand(roomEnvironment.close, { reportFailure: false });
  const markRead = useAtomCommand(roomEnvironment.markRead, { reportFailure: false });
  const loadHistory = useAtomCommand(roomEnvironment.history, { reportFailure: false });
  const loadMessage = useAtomCommand(roomEnvironment.getMessage, { reportFailure: false });

  const report = (result: AtomCommandResult<unknown, unknown>, fallback: string) => {
    if (result._tag !== "Failure") {
      setError(null);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    setError(errorDisplayMessage(squashAtomCommandFailure(result), m) ?? fallback);
  };

  const unreadThrough = state.lastSeq > state.readSeq ? state.lastSeq : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the server the user saw the room, which clears its unread dot on every device
  useEffect(() => {
    if (unreadThrough === null || !props.canOperate || !focused) return;
    void markRead({ environmentId, input: { roomId, throughSeq: unreadThrough } });
  }, [unreadThrough, props.canOperate, focused, environmentId, roomId, markRead]);

  const speakerOfThread = (threadId: ThreadId, handle: string): RoomSpeaker =>
    speakers.find((speaker) => speaker.threadId === threadId) ?? {
      threadId,
      handle,
      name: `@${handle}`,
      title: null,
      driver: null,
      tone: null,
    };
  const shellOf = (threadId: ThreadId) =>
    shells[room.members.findIndex((member) => member.threadId === threadId)] ?? null;
  const runControl = async (action: RoomControlAction) =>
    report(
      await control({
        environmentId,
        input: { roomId, operationId: uuidv4(), expectedVersion: state.version, action },
      }),
      gt`The notice board could not be changed. Try again.`,
    );
  const openThread = (threadId: ThreadId) =>
    navigation.dispatch(StackActions.push("Thread", { environmentId, threadId }));
  const editNotice = () =>
    navigation.dispatch(StackActions.push("RoomNotice", { environmentId, taskGroupId: roomId }));
  const openMembers = () =>
    navigation.dispatch(StackActions.push("RoomMembers", { environmentId, taskGroupId: roomId }));

  const context: RoomTimelineContext = {
    environmentId,
    speakerOfThread,
    speakerOf: (handle) => speakers.find((speaker) => speaker.handle === handle),
    messageOf: (seq) => room.messages.find((message) => message.seq === seq),
    notice: room.notice.text,
    canOperate: canWrite,
    waitingLabelOf: (threadId) =>
      (shellOf(threadId)?.runtime?.activeRunId ?? null) === null
        ? null
        : gt`waits for its current turn to end`,
    onReply: (message: RoomMessage) =>
      setReply({
        seq: message.seq,
        author:
          message.author.type === "agent"
            ? roomSpeakerLabel(speakerOfThread(message.author.threadId, message.author.handle))
            : message.author.type === "user"
              ? gt`you`
              : gt`system`,
        mention: message.author.type === "agent" ? message.author.handle : null,
      }),
    onReadWhole: (seq) =>
      void loadMessage({ environmentId, input: { roomId, seq } }).then((loaded) => {
        if (loaded._tag !== "Success") return;
        setOlder((current) => [
          ...current,
          { messages: [loaded.value], wakes: [], deliveries: [], hasEarlier: room.hasEarlier },
        ]);
      }),
    onWake: (threadId, seq, type) =>
      void updateMember({ environmentId, input: { roomId, threadId, action: { type, seq } } }).then(
        (updated) => report(updated, gt`The member could not be woken. Try again.`),
      ),
    onRestoreNotice: (text) =>
      void setNotice({
        environmentId,
        input: { roomId, text, expectedRevision: room.notice.revision },
      }).then((saved) => report(saved, gt`The notice was not saved. Try again.`)),
    onOpenThread: openThread,
  };

  const loadEarlier = async () => {
    const first = room.messages[0]?.seq;
    if (first === undefined || loadingEarlier) return;
    setLoadingEarlier(true);
    const page = await loadHistory({ environmentId, input: { roomId, beforeSeq: first } });
    setLoadingEarlier(false);
    if (page._tag === "Success") setOlder((current) => [...current, page.value]);
  };
  const send = async (text: string) => {
    const sent = await post({
      environmentId,
      input: {
        roomId,
        messageId: RoomMessageId.make(uuidv4()),
        text,
        ...(reply === null ? {} : { replyTo: reply.seq }),
      },
    });
    report(sent, gt`The message was not sent. Try again.`);
    if (sent._tag !== "Success") return false;
    setReply(null);
    return true;
  };

  const menuItems: ReadonlyArray<AppBarMenuItem> = props.canOperate
    ? open
      ? [
          ...(room.notice.text.length === 0
            ? [{ id: "add-notice", title: gt`Add notice`, onPress: editNotice }]
            : []),
          state.pausedAt === null
            ? { id: "pause", title: gt`Pause`, onPress: () => void runControl({ type: "pause" }) }
            : {
                id: "resume",
                title: gt`Continue`,
                onPress: () => void runControl({ type: "resume" }),
              },
          {
            id: "stop",
            title: gt`Stop discussion`,
            onPress: () => void runControl({ type: "stop" }),
          },
          {
            id: "close",
            title: gt`Close notice board`,
            destructive: true,
            onPress: () =>
              void closeRoom({ environmentId, input: { roomId } }).then((closed) =>
                report(closed, gt`The notice board could not be closed. Try again.`),
              ),
          },
        ]
      : [
          {
            id: "reopen",
            title: gt`Reopen notice board`,
            onPress: () =>
              void openRoom({ environmentId, input: { roomId } }).then((opened) =>
                report(opened, gt`The notice board could not be changed. Try again.`),
              ),
          },
        ]
    : [];
  const subtitle = !open
    ? gt({ context: "a closed room" })`Closed`
    : state.pausedAt !== null
      ? state.pauseReason === "budget"
        ? gt`Paused at budget`
        : gt({ context: "a paused room" })`Paused`
      : null;

  return (
    <KeyboardAvoidingView automaticOffset behavior="height" className="flex-1 bg-screen">
      <AppBar
        title={props.title}
        subtitle={subtitle}
        onBack={props.onBack}
        actions={[
          {
            accessibilityLabel: gt`Members`,
            icon: "person.2",
            onPress: openMembers,
          },
        ]}
        menus={
          menuItems.length === 0
            ? []
            : [{ title: gt`Notice board`, icon: "ellipsis", items: menuItems }]
        }
      />
      {room.notice.text.length === 0 && error === null ? null : (
        <View
          className="gap-2 border-b border-border-subtle px-4 pb-2"
          style={{ paddingTop: barOverlap + 8 }}
        >
          {room.notice.text.length === 0 ? null : (
            <View className="flex-row items-start gap-2">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Notice`}
                accessibilityState={{ expanded: noticeExpanded }}
                onPress={() => setNoticeExpanded((current) => !current)}
                className="min-w-0 flex-1 active:opacity-60"
              >
                <Text
                  numberOfLines={noticeExpanded ? undefined : 2}
                  className="text-sm text-foreground"
                >
                  {room.notice.text}
                </Text>
              </Pressable>
              {canWrite ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Edit the notice`}
                  hitSlop={10}
                  onPress={editNotice}
                  className="pt-0.5 active:opacity-60"
                >
                  <SymbolView name="pencil" size={14} tintColorClassName="accent-icon-muted" />
                </Pressable>
              ) : null}
            </View>
          )}
          {error === null ? null : (
            <Text selectable className="text-sm text-danger-foreground">
              {error}
            </Text>
          )}
        </View>
      )}
      <RoomTimeline
        entries={timeline}
        context={context}
        hasEarlier={room.hasEarlier}
        loadingEarlier={loadingEarlier}
        onLoadEarlier={() => void loadEarlier()}
        bottomInset={composerHeight + 12}
      />
      <RoomComposer
        speakers={speakers}
        state={state}
        disabled={!canWrite}
        draft={draft}
        onDraftChange={setDraft}
        reply={reply}
        onCancelReply={() => setReply(null)}
        onContinue={() => void runControl({ type: "resume" })}
        onStop={
          canWrite && hasStoppableRoomWork(props.room) ? () => runControl({ type: "stop" }) : null
        }
        onSend={send}
        bottomInset={bottomInset}
        onHeightChange={setComposerHeight}
      />
    </KeyboardAvoidingView>
  );
}
