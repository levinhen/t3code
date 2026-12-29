import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import {
  roomRequestStateLabel,
  roomSpeakerLabel,
  roomSystemText,
} from "@t3tools/client-runtime/state/room-presentation";
import type { RoomRequestRecipient } from "@t3tools/client-runtime/state/room-timeline";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { type RoomMessage, roomLeadingMentions } from "@t3tools/contracts/room";
import { part, plural, T, useGT, useMessages, Var } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import type { RoomSpeaker } from "./room-logic";

export type RoomWakeAction = "wake-blocked" | "wake-again";

/** What a message row needs from the room around it. */
export interface RoomMessageContext {
  /** The member a handle names while it is in the room. */
  readonly speakerOf: (handle: string) => RoomSpeaker | undefined;
  readonly messageOf: (seq: number) => RoomMessage | undefined;
  /** The notice now, so an earlier version can be put back. */
  readonly notice: string;
  readonly canOperate: boolean;
  /** Why a woken member has not started yet, or null when nothing holds it. */
  readonly waitingLabelOf: (threadId: ThreadId) => string | null;
  readonly onReply: (message: RoomMessage) => void;
  readonly onReadWhole: (seq: number) => void;
  readonly onWake: (threadId: ThreadId, seq: number, action: RoomWakeAction) => void;
  readonly onRestoreNotice: (text: string) => void;
}

const STATE_TONE: Record<RoomRequestRecipient["state"], string> = {
  waiting: "text-foreground-muted",
  held: "text-warning-foreground",
  blocked: "text-warning-foreground",
  delivering: "text-foreground-secondary",
  working: "text-foreground-secondary",
  replied: "text-foreground-secondary",
  ended: "text-warning-foreground",
  done: "text-foreground-secondary",
  interrupted: "text-warning-foreground",
  failed: "text-danger-foreground",
  dropped: "text-foreground-muted",
};

/** Ended without the answer the message wanted, so the user can ask again. */
const WAKE_AGAIN_STATES: ReadonlySet<RoomRequestRecipient["state"]> = new Set([
  "ended",
  "interrupted",
  "failed",
]);

export function RoomMarkdown(props: { readonly markdown: string }) {
  const styles = useMarkdownPreviewStyles();
  const openLink = useOpenPullRequest();
  return (
    <SelectableMarkdownText
      markdown={props.markdown}
      textStyle={styles.nativeTextStyle}
      preserveSoftBreaks
      onLinkPress={(href) => void openLink(href)}
    />
  );
}

/** A room message the server posted: who joined, a pause, a notice change. */
export function RoomSystemRow(props: {
  readonly message: RoomMessage;
  readonly context: RoomMessageContext;
}) {
  const { message, context } = props;
  const m = useMessages();
  const gt = useGT();
  const [showNotice, setShowNotice] = useState(false);
  const args = message.systemArgs ?? {};
  const blockedThread = message.systemKind === "wake-blocked" ? args.threadId : undefined;
  const noticeVersion =
    message.systemKind === "notice-changed" && (args.text ?? "").length > 0 ? args.text! : null;
  return (
    <View className="items-center gap-1.5 px-4 py-1">
      <Text className="text-center text-xs text-foreground-muted">
        {roomSystemText(message, m, (handle) => {
          const speaker = context.speakerOf(handle);
          return speaker === undefined ? `@${handle}` : roomSpeakerLabel(speaker);
        })}
      </Text>
      {noticeVersion === null ? null : (
        <Pressable
          accessibilityRole="button"
          onPress={() => setShowNotice((current) => !current)}
          className="active:opacity-60"
        >
          <Text className="text-xs text-primary">
            {showNotice ? gt`Hide` : gt({ context: "show a version of the room notice" })`Show`}
          </Text>
        </Pressable>
      )}
      {noticeVersion !== null && showNotice ? (
        <View className="w-full gap-2 rounded-2xl bg-card px-3 py-2">
          <Text selectable className="text-sm text-foreground">
            {noticeVersion}
          </Text>
          {context.canOperate && noticeVersion !== context.notice ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => context.onRestoreNotice(noticeVersion)}
              className="self-end active:opacity-60"
            >
              <Text className="text-xs font-t3-medium text-primary">
                <T>Restore this version</T>
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {blockedThread !== undefined && args.seq !== undefined && context.canOperate ? (
        <Pressable
          accessibilityRole="button"
          onPress={() =>
            context.onWake(ThreadId.make(blockedThread), Number(args.seq), "wake-blocked")
          }
          className="active:opacity-60"
        >
          <Text className="text-xs font-t3-medium text-primary">
            <T>
              Wake @<Var>{args.target}</Var> as me
            </T>
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** A message the user or a member posted, as a chat bubble with whom it woke under it. */
export function RoomMessageBubble(props: {
  readonly message: RoomMessage;
  readonly recipients: ReadonlyArray<RoomRequestRecipient>;
  readonly context: RoomMessageContext;
}) {
  const { message, context } = props;
  const gt = useGT();
  const m = useMessages();
  const fromUser = message.author.type === "user";
  const nameOf = (handle: string) => {
    const speaker = context.speakerOf(handle);
    return speaker === undefined ? `@${handle}` : roomSpeakerLabel(speaker);
  };
  // The members a message asks lead its text; older messages named them apart from it.
  const leading = roomLeadingMentions(message.text);
  const body = message.text.slice(leading.bodyStart).trim();
  const named = leading.bodyStart > 0 ? leading.mentions : message.mentions;
  const audience =
    named === "all" ? gt`everyone` : named.length > 0 ? named.map(nameOf).join(", ") : null;
  const header = fromUser
    ? (audience ?? (message.replyTo === null ? gt`everyone` : null))
    : message.kind === "request"
      ? audience === null
        ? gt`Request`
        : gt`Request → ${{ audience }}`
      : gt({ context: "a room message that wakes no one" })`Notify`;
  const replyTarget = message.replyTo === null ? undefined : context.messageOf(message.replyTo);
  const time = formatCompactRelativeTime(message.createdAt, m);
  return (
    <View className={cn("gap-1", fromUser ? "items-end" : "items-start")}>
      <View
        className={cn(
          "max-w-[88%] gap-1 rounded-2xl px-3 py-2",
          fromUser ? "rounded-br-md bg-user-bubble" : "rounded-bl-md bg-card",
        )}
      >
        {header === null ? null : (
          <Text
            numberOfLines={2}
            className={cn(
              "text-xs",
              fromUser ? "text-user-bubble-foreground-muted" : "text-foreground-muted",
            )}
          >
            {fromUser ? `→ ${header}` : header}
          </Text>
        )}
        {replyTarget === undefined ? null : (
          <View className="border-l-2 border-border pl-2">
            <Text
              numberOfLines={1}
              className={cn(
                "text-xs",
                fromUser ? "text-user-bubble-foreground-muted" : "text-foreground-muted",
              )}
            >
              {gt`Reply to #${{ seq: replyTarget.seq }}`}
              {` ${replyTarget.text.slice(roomLeadingMentions(replyTarget.text).bodyStart)}`}
            </Text>
          </View>
        )}
        {body.length === 0 ? null : fromUser ? (
          <Text selectable className="text-base text-user-bubble-foreground">
            {body}
          </Text>
        ) : (
          <RoomMarkdown markdown={body} />
        )}
        {message.truncated === true ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => context.onReadWhole(message.seq)}
            className="self-start active:opacity-60"
          >
            <Text className="text-xs font-t3-medium text-primary">
              <T>Show all</T>
            </Text>
          </Pressable>
        ) : null}
        {message.attachments === undefined || message.attachments.length === 0 ? null : (
          <Text className="text-xs text-foreground-muted">
            {gt`${plural(
              { count: message.attachments.length },
              {
                one: part`${{ count: message.attachments.length }} file attached`,
                other: part`${{ count: message.attachments.length }} files attached`,
              },
            )}`}
          </Text>
        )}
        <View className="flex-row items-center justify-end gap-2">
          <Text
            className={cn(
              "text-2xs tabular-nums",
              fromUser ? "text-user-bubble-foreground-muted" : "text-foreground-muted",
            )}
          >
            {`#${message.seq} · ${time}`}
          </Text>
          {context.canOperate ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Reply to #${{ seq: message.seq }}`}
              hitSlop={10}
              onPress={() => context.onReply(message)}
              className="active:opacity-60"
            >
              <SymbolView
                name="arrow.uturn.backward"
                size={12}
                tintColorClassName="accent-icon-muted"
              />
            </Pressable>
          ) : null}
        </View>
      </View>
      {props.recipients.length === 0 ? null : (
        <View
          className={cn(
            "max-w-[88%] flex-row flex-wrap gap-x-3 gap-y-1",
            fromUser ? "justify-end" : "justify-start",
          )}
        >
          {props.recipients.map((recipient) => (
            <View key={recipient.threadId} className="flex-row items-center gap-1.5">
              <Text numberOfLines={1} className={cn("text-xs", STATE_TONE[recipient.state])}>
                {`${nameOf(recipient.handle)} · ${
                  (recipient.state === "waiting"
                    ? context.waitingLabelOf(recipient.threadId)
                    : null) ?? roomRequestStateLabel(recipient.state, m)
                }${
                  recipient.reminded
                    ? ` · ${gt({ context: "T3 woke a room member again to answer" })`reminded`}`
                    : ""
                }`}
              </Text>
              {context.canOperate && recipient.member && recipient.state === "blocked" ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => context.onWake(recipient.threadId, message.seq, "wake-blocked")}
                  className="active:opacity-60"
                >
                  <Text className="text-xs font-t3-medium text-primary">
                    <T>Wake as me</T>
                  </Text>
                </Pressable>
              ) : null}
              {context.canOperate && recipient.member && WAKE_AGAIN_STATES.has(recipient.state) ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => context.onWake(recipient.threadId, message.seq, "wake-again")}
                  className="active:opacity-60"
                >
                  <Text className="text-xs font-t3-medium text-primary">
                    <T>Wake again</T>
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}
