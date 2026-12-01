import type { RoomRequestRecipient } from "@t3tools/client-runtime/state/room-timeline";
import { type EnvironmentId, type RoomMessage, ThreadId } from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { CornerUpLeftIcon } from "lucide-react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatShortTimestamp } from "~/timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { roomRequestStateLabel, roomSystemText } from "./room.logic";
import { RoomMessageAttachments } from "./RoomAttachments";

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
  /** For a system line about a member: its handle now. */
  readonly currentHandle: string | undefined;
  /** What the room calls the member with this handle, such as "Opus 5.5 xh (实现群聊…)". */
  readonly nameOf: (handle: string) => string;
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
  if (message.author.type === "system") {
    const args = message.systemArgs ?? {};
    const blockedThread = message.systemKind === "wake-blocked" ? args.threadId : undefined;
    return (
      <div
        className="flex flex-wrap items-center justify-center gap-2 text-center text-xs text-muted-foreground"
        data-room-seq={message.seq}
      >
        <span>{roomSystemText(message, m, props.currentHandle)}</span>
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
  const audience =
    message.mentions === "all"
      ? gt("everyone")
      : message.mentions.length > 0
        ? message.mentions.map(props.nameOf).join(", ")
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
            <span className="text-xs text-muted-foreground">{`→ ${audience ?? gt("everyone")}`}</span>
          ) : message.kind === "request" ? (
            <Badge variant="info" className="self-start">
              {audience === null ? gt("Request") : gt("Request → {audience}", { audience })}
            </Badge>
          ) : (
            <Badge variant="secondary" className="self-start">
              <T context="a room message that wakes no one">Notify</T>
            </Badge>
          )}
          {props.replyTarget !== undefined ? (
            <div className="border-s-2 ps-2 text-xs text-muted-foreground">
              <span className="font-medium">
                {gt("Reply to #{seq}", { seq: props.replyTarget.seq })}
              </span>{" "}
              <span className="line-clamp-1">{props.replyTarget.text}</span>
            </div>
          ) : null}
          <ChatMarkdown
            text={message.text}
            cwd={undefined}
            environmentId={props.environmentId}
            lineBreaks
          />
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
              aria-label={gt("Reply to #{seq}", { seq: message.seq })}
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
                {props.nameOf(recipient.handle)} ·{" "}
                {(recipient.state === "waiting"
                  ? props.waitingLabelOf(recipient.threadId)
                  : null) ?? roomRequestStateLabel(recipient.state, m)}
                {recipient.reminded ? (
                  <span className="opacity-70">
                    {" · "}
                    {gt("reminded", { $context: "T3 woke a room member again to answer" })}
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
