import { LegendList } from "@legendapp/list/react-native";
import { roomSystemGroupText } from "@t3tools/client-runtime/state/room-presentation";
import type {
  RoomTimelineEntry,
  RoomTimelineMessage,
} from "@t3tools/client-runtime/state/room-timeline";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { T, useGT, useMessages } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useRoomRunReply } from "../../state/rooms";
import type { RoomSpeaker } from "./room-logic";
import {
  RoomMarkdown,
  RoomMessageBubble,
  type RoomMessageContext,
  RoomSystemRow,
} from "./RoomMessageRow";
import { RoomAvatar, RoomSpeakerLine } from "./RoomSpeakerParts";

type RunEntry = Extract<RoomTimelineEntry, { readonly type: "run" }>;
type SystemGroupEntry = Extract<RoomTimelineEntry, { readonly type: "system-group" }>;

const RUNNING_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "running",
  "starting",
  "preparing",
  "waiting",
]);

/** What the timeline needs beyond its messages: members by thread and opening their threads. */
export interface RoomTimelineContext extends RoomMessageContext {
  readonly environmentId: EnvironmentId;
  /** A member as the room names it, or as it went by when it posted. */
  readonly speakerOfThread: (threadId: ThreadId, handle: string) => RoomSpeaker;
  readonly onOpenThread: (threadId: ThreadId) => void;
}

function SpeakerGroup(props: { readonly speaker: RoomSpeaker; readonly children: ReactNode }) {
  return (
    <View className="flex-row gap-2">
      <View className="justify-end">
        <RoomAvatar speaker={props.speaker} />
      </View>
      <View className="min-w-0 flex-1 items-start gap-1">
        <RoomSpeakerLine speaker={props.speaker} className="px-1" />
        {props.children}
      </View>
    </View>
  );
}

/** A finished run's reply to the user, read from the member's thread. */
function RunReply(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly run: OrchestrationV2Run;
}) {
  const reply = useRoomRunReply(props.environmentId, props.threadId, props.run.id);
  if (reply === null) return null;
  return (
    <View className="max-w-[88%] rounded-2xl rounded-bl-md bg-card px-3 py-2">
      <RoomMarkdown markdown={reply} />
    </View>
  );
}

/**
 * One member's run, compact: how it stands, and a way into the member's thread for its work. The
 * room messages it posted stay with it, and once it ends its last message is its reply to you.
 */
function RunRow(props: {
  readonly entry: RunEntry;
  readonly context: RoomTimelineContext;
  readonly renderPost: (post: RoomTimelineMessage) => ReactNode;
}) {
  const { entry, context } = props;
  const gt = useGT();
  const running = RUNNING_STATUSES.has(entry.run.status);
  const statusLabel = running
    ? gt({ context: "a room member's run in progress" })`working`
    : entry.run.status === "completed"
      ? gt({ context: "a room member's finished run" })`done`
      : entry.run.status === "interrupted" || entry.run.status === "cancelled"
        ? gt({ context: "a room member's run the user stopped" })`stopped`
        : entry.run.status === "failed"
          ? gt({ context: "a room member's run" })`failed`
          : entry.run.status;
  const speaker = context.speakerOfThread(entry.threadId, entry.handle);
  return (
    <SpeakerGroup speaker={speaker}>
      <Pressable
        accessibilityRole="link"
        accessibilityHint={gt`Opens this member's thread`}
        onPress={() => context.onOpenThread(entry.threadId)}
        className="flex-row items-center gap-1.5 rounded-xl border border-dashed border-border px-3 py-1.5 active:opacity-60"
      >
        {running ? <AppActivityIndicator size="small" /> : null}
        <Text className="text-xs text-foreground-muted">
          {entry.forRoom
            ? statusLabel
            : `${statusLabel} · ${gt({ context: "a member's run the user started in its own thread" })`Private`}`}
        </Text>
        <Text className="text-xs text-foreground-secondary">
          <T>Open thread</T>
        </Text>
        <SymbolView name="chevron.right" size={10} tintColorClassName="accent-icon-subtle" />
      </Pressable>
      {entry.posts.map(props.renderPost)}
      {running ? null : (
        <RunReply environmentId={context.environmentId} threadId={entry.threadId} run={entry.run} />
      )}
    </SpeakerGroup>
  );
}

/** Joins, leaves and notice changes in a row as one line that opens to show each above it. */
function SystemGroupRow(props: {
  readonly entry: SystemGroupEntry;
  readonly context: RoomTimelineContext;
}) {
  const m = useMessages();
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <View className="gap-1.5">
      {open
        ? props.entry.messages.map((item) => (
            <RoomSystemRow key={item.key} message={item.message} context={props.context} />
          ))
        : null}
      <Pressable
        accessibilityRole="button"
        onPress={() => setOpen((current) => !current)}
        className="items-center gap-1 px-4 py-1 active:opacity-60"
      >
        <Text className="text-center text-xs text-foreground-muted">
          {roomSystemGroupText(
            props.entry.messages.map((item) => item.message),
            m,
          )}
        </Text>
        <Text className="text-xs text-primary">
          {open
            ? gt({ context: "collapse room events folded into one line" })`Hide`
            : gt({ context: "expand room events folded into one line" })`Show`}
        </Text>
      </Pressable>
    </View>
  );
}

function TimelineRow(props: {
  readonly entry: RoomTimelineEntry;
  readonly context: RoomTimelineContext;
}) {
  const { entry, context } = props;
  const renderMessage = (item: RoomTimelineMessage) =>
    item.message.author.type === "system" ? (
      <RoomSystemRow key={item.key} message={item.message} context={context} />
    ) : (
      <RoomMessageBubble
        key={item.key}
        message={item.message}
        recipients={item.recipients}
        context={context}
      />
    );
  if (entry.type === "system-group") {
    return <SystemGroupRow entry={entry} context={context} />;
  }
  if (entry.type === "run") {
    return <RunRow entry={entry} context={context} renderPost={renderMessage} />;
  }
  const { author } = entry.message;
  if (author.type !== "agent") return renderMessage(entry);
  return (
    <SpeakerGroup speaker={context.speakerOfThread(author.threadId, author.handle)}>
      {renderMessage(entry)}
    </SpeakerGroup>
  );
}

/**
 * The room's messages with its members' runs between them, newest at the bottom. Only the rows
 * on screen render, and a member's streaming turn does not rebuild the list: runs change it only
 * when their status does.
 */
export function RoomTimeline(props: {
  readonly entries: ReadonlyArray<RoomTimelineEntry>;
  readonly context: RoomTimelineContext;
  readonly hasEarlier: boolean;
  readonly loadingEarlier: boolean;
  readonly onLoadEarlier: () => void;
  readonly bottomInset: number;
}) {
  const gt = useGT();
  return (
    <LegendList
      renderScrollComponent={NativeScrollView}
      className="flex-1"
      data={props.entries}
      extraData={props.context}
      keyExtractor={(entry) => entry.key}
      getItemType={(entry) => (entry.type === "message" ? entry.message.author.type : entry.type)}
      renderItem={({ item }) => (
        <View className="py-1.5">
          <TimelineRow entry={item} context={props.context} />
        </View>
      )}
      estimatedItemSize={96}
      alignItemsAtEnd
      initialScrollAtEnd
      maintainScrollAtEnd
      maintainVisibleContentPosition
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{
        paddingHorizontal: 16,
        paddingTop: 8,
        paddingBottom: props.bottomInset,
      }}
      ListHeaderComponent={
        props.hasEarlier ? (
          <Pressable
            accessibilityRole="button"
            disabled={props.loadingEarlier}
            onPress={props.onLoadEarlier}
            className="flex-row items-center justify-center gap-2 py-3 active:opacity-60"
          >
            {props.loadingEarlier ? <AppActivityIndicator size="small" /> : null}
            <Text className="text-sm text-primary">{gt`Load earlier messages`}</Text>
          </Pressable>
        ) : null
      }
      ListEmptyComponent={
        <Text className="px-6 py-10 text-center text-sm text-foreground-muted">
          <T>
            Ask the members something. Your message wakes the ones you mention at its start, or
            every member when it starts with no mention.
          </T>
        </Text>
      }
    />
  );
}
