import {
  roomRequestStateLabel,
  roomSpeakerLabel,
  roomSystemText,
} from "@t3tools/client-runtime/state/room-presentation";
import type { RoomRequestRecipient } from "@t3tools/client-runtime/state/room-timeline";
import {
  type EnvironmentId,
  type RoomMessage,
  ThreadId,
  roomLeadingMentions,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { CornerUpLeftIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatShortTimestamp } from "~/timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import type { RoomSpeaker } from "./room.logic";
import { RoomMessageAttachments } from "./RoomAttachments";
import { RoomMentionPill } from "./RoomSpeaker";

const STATE_BADGE = {
  waiting: "secondary",
  held: "warning",
  blocked: "warning",
  delivering: "info",
  working: "info",
  replied: "success",
  ended: "warning",
  done: "success",
  interrupted: "warning",
  failed: "error",
  dropped: "secondary",
} as const;

/** Ended without the answer the message wanted, so the user can ask again. */
const WAKE_AGAIN_STATES: ReadonlySet<RoomRequestRecipient["state"]> = new Set([
  "ended",
  "interrupted",
  "failed",
]);

export function RoomMessageRow(props: {
  readonly environmentId: EnvironmentId;
  readonly message: RoomMessage;
  readonly replyTarget: RoomMessage | undefined;
  readonly recipients: ReadonlyArray<RoomRequestRecipient>;
  /** The member a handle names, while it is in the room. */
  readonly speakerOf: (handle: string) => RoomSpeaker | undefined;
  /** A member by its thread, also one that has left, as system lines name it. */
  readonly speakerOfThread: (threadId: ThreadId, handle: string) => RoomSpeaker;
  /** The room's notice now, so an earlier version can be put back. */
  readonly notice: string;
  /** Puts an earlier version of the notice back; absent when the user cannot. */
  readonly onRestoreNotice: ((text: string) => void) | undefined;
  readonly waitingLabelOf: (threadId: ThreadId) => string | null;
  readonly canOperate: boolean;
  readonly onReadWhole: (seq: number) => void;
  readonly onReply: (message: RoomMessage) => void;
  readonly onWake: (threadId: ThreadId, seq: number, type: "wake-blocked" | "wake-again") => void;
}) {
  const { message } = props;
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [showNotice, setShowNotice] = useState(false);
  const nameOf = (handle: string) => {
    const speaker = props.speakerOf(handle);
    return speaker === undefined ? `@${handle}` : roomSpeakerLabel(speaker);
  };
  if (message.author.type === "system") {
    const args = message.systemArgs ?? {};
    const memberName = (handle: string, threadId: string | undefined) =>
      threadId === undefined
        ? nameOf(handle)
        : roomSpeakerLabel(props.speakerOfThread(ThreadId.make(threadId), handle));
    const blockedThread = message.systemKind === "wake-blocked" ? args.threadId : undefined;
    const noticeVersion =
      message.systemKind === "notice-changed" && (args.text ?? "").length > 0 ? args.text! : null;
    return (
      <div
        className="flex flex-wrap items-center justify-center gap-2 text-center text-xs text-muted-foreground"
        data-room-seq={message.seq}
      >
        <span>{roomSystemText(message, m, memberName)}</span>
        {noticeVersion === null ? null : (
          <Button size="xs" variant="link" onClick={() => setShowNotice((current) => !current)}>
            {showNotice ? <T>Hide</T> : <T context="show a version of the room notice">Show</T>}
          </Button>
        )}
        {noticeVersion !== null && showNotice ? (
          <div className="flex w-full max-w-xl flex-col gap-1.5 rounded-lg border bg-card px-3 py-2 text-start text-sm text-foreground">
            <p className="whitespace-pre-wrap wrap-anywhere">{noticeVersion}</p>
            {props.onRestoreNotice !== undefined && noticeVersion !== props.notice ? (
              <Button
                size="xs"
                variant="outline"
                className="self-end"
                onClick={() => props.onRestoreNotice?.(noticeVersion)}
              >
                <T>Restore this version</T>
              </Button>
            ) : null}
          </div>
        ) : null}
        {blockedThread !== undefined && args.seq !== undefined && props.canOperate ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              props.onWake(ThreadId.make(blockedThread), Number(args.seq), "wake-blocked")
            }
          >
            <T>
              Wake @<Var>{args.target}</Var> as me
            </T>
          </Button>
        ) : null}
      </div>
    );
  }
  const fromUser = message.author.type === "user";
  // The members a message asks lead its text; older messages named them apart from it.
  const leading = roomLeadingMentions(message.text);
  const body = message.text.slice(leading.bodyStart);
  const audience =
    leading.bodyStart > 0
      ? null
      : message.mentions === "all"
        ? gt`everyone`
        : message.mentions.length > 0
          ? message.mentions.map(nameOf).join(", ")
          : null;
  const header = fromUser
    ? audience === null && leading.bodyStart === 0 && message.replyTo === null
      ? gt`everyone`
      : audience
    : null;
  return (
    <div
      className={cn("group/room-message flex w-full flex-col gap-1", fromUser && "items-end")}
      data-room-seq={message.seq}
    >
      <div className={cn("flex max-w-[85%] items-center gap-1", fromUser && "flex-row-reverse")}>
        <div
          className={cn(
            "flex min-w-0 flex-col gap-1 rounded-2xl border px-3 py-2 text-sm",
            fromUser ? "rounded-br-md bg-secondary" : "rounded-bl-md bg-card",
          )}
        >
          {fromUser ? (
            header === null ? null : (
              <span className="text-xs text-muted-foreground">{`→ ${header}`}</span>
            )
          ) : message.kind === "request" ? (
            <Badge variant="info" className="self-start">
              {audience === null ? gt`Request` : gt`Request → ${{ audience }}`}
            </Badge>
          ) : (
            <Badge variant="secondary" className="self-start">
              <T context="a room message that wakes no one">Notify</T>
            </Badge>
          )}
          {props.replyTarget !== undefined ? (
            <div className="border-s-2 ps-2 text-xs text-muted-foreground">
              <span className="font-medium">{gt`Reply to #${{ seq: props.replyTarget.seq }}`}</span>{" "}
              <span className="line-clamp-1">
                {props.replyTarget.text.slice(
                  roomLeadingMentions(props.replyTarget.text).bodyStart,
                )}
              </span>
            </div>
          ) : null}
          {leading.bodyStart === 0 ? null : (
            <div className="flex flex-wrap gap-1">
              {leading.mentions === "all" ? (
                <RoomMentionPill handle="all" speaker={undefined} />
              ) : (
                leading.mentions.map((handle) => (
                  <RoomMentionPill key={handle} handle={handle} speaker={props.speakerOf(handle)} />
                ))
              )}
            </div>
          )}
          {body.trim().length === 0 ? null : (
            <ChatMarkdown
              text={body}
              cwd={undefined}
              environmentId={props.environmentId}
              lineBreaks
            />
          )}
          {message.attachments === undefined || message.attachments.length === 0 ? null : (
            <RoomMessageAttachments
              environmentId={props.environmentId}
              attachments={message.attachments}
            />
          )}
          {message.truncated === true ? (
            <Button
              size="xs"
              variant="link"
              className="self-start"
              onClick={() => props.onReadWhole(message.seq)}
            >
              <T>Show all</T>
            </Button>
          ) : null}
          <span className="self-end text-2xs text-muted-foreground tabular-nums">
            {`#${message.seq} · ${formatShortTimestamp(message.createdAt, timestampFormat)}`}
          </span>
        </div>
        {props.canOperate ? (
          <span className="shrink-0 opacity-0 group-hover/room-message:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Reply to #${{ seq: message.seq }}`}
              onClick={() => props.onReply(message)}
            >
              <CornerUpLeftIcon aria-hidden />
            </Button>
          </span>
        ) : null}
      </div>
      {props.recipients.length > 0 ? (
        <div className="flex max-w-[85%] flex-wrap items-center gap-1.5 text-xs">
          {props.recipients.map((recipient) => (
            <span key={recipient.threadId} className="inline-flex items-center gap-1">
              <Badge variant={STATE_BADGE[recipient.state]}>
                {nameOf(recipient.handle)} ·{" "}
                {(recipient.state === "waiting"
                  ? props.waitingLabelOf(recipient.threadId)
                  : null) ?? roomRequestStateLabel(recipient.state, m)}
                {recipient.reminded ? (
                  <span className="opacity-70">
                    {" · "}
                    {gt({ context: "T3 woke a room member again to answer" })`reminded`}
                  </span>
                ) : null}
              </Badge>
              {props.canOperate && recipient.member && recipient.state === "blocked" ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => props.onWake(recipient.threadId, message.seq, "wake-blocked")}
                >
                  <T>Wake as me</T>
                </Button>
              ) : null}
              {props.canOperate && recipient.member && WAKE_AGAIN_STATES.has(recipient.state) ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => props.onWake(recipient.threadId, message.seq, "wake-again")}
                >
                  <T>Wake again</T>
                </Button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
