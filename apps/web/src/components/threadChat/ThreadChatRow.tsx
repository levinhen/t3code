import { useAtomValue } from "@effect/atom-react";
import { T, useMessages } from "gt-react";
import { type ReactNode, use } from "react";

import { cn } from "~/lib/utils";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { RoomAvatar, roomNameColor } from "../room/RoomSpeaker";
import { type ChatReply, HOST_MEMBER, memberKeyOf } from "./threadChat.logic";
import { hostSpeakersAtom, type ThreadSpeaker, type ThreadSpeakers } from "./threadSpeakers";

/** Who a reply is from: the name in the member's color, then what sets it apart. */
export function ThreadSpeakerName(props: {
  readonly name: string;
  readonly tone: number | null;
  readonly note?: ReactNode;
  readonly className?: string;
}) {
  return (
    <p className={cn("flex min-w-0 items-baseline gap-1.5 text-sm", props.className)}>
      <span className={cn("min-w-0 truncate font-semibold", roomNameColor({ tone: props.tone }))}>
        {props.name}
      </span>
      {props.note == null ? null : (
        <span className="shrink-0 text-xs text-muted-foreground">{props.note}</span>
      )}
    </p>
  );
}

/** The model that wrote a reply: an older turn keeps its own after the thread switched models. */
function useReplySpeaker(speaker: ThreadSpeaker, reply: ChatReply): ThreadSpeaker {
  const ctx = use(TimelineRowCtx);
  const wrote =
    reply.speaker === HOST_MEMBER && reply.runId !== null
      ? ctx.runs.find((run) => run.id === reply.runId)?.modelSelection
      : undefined;
  const { instanceId, model } = wrote ?? speaker.member;
  const host = useAtomValue(
    hostSpeakersAtom(ctx.activeThreadEnvironmentId, { instanceId, model }),
    (speakers) => speakers.get(HOST_MEMBER),
  );
  return wrote === undefined || memberKeyOf(wrote) === memberKeyOf(speaker.member)
    ? speaker
    : (host ?? speaker);
}

export const REPLY_FACE_SIZE = "size-7.5 sm:size-9.5";

export function ReplyFace(props: { readonly reply: ChatReply; readonly speaker: ThreadSpeaker }) {
  const speaker = useReplySpeaker(props.speaker, props.reply);
  return <RoomAvatar speaker={speaker} className={cn("shadow-xs/5", REPLY_FACE_SIZE)} />;
}

/** The time of a message or answer. Outside a chat, rows show theirs on hover. */
export function ThreadChatTime(props: { readonly at: string; readonly className?: string }) {
  const { timestampFormat } = use(TimelineRowCtx);
  const m = useMessages();
  return (
    <span
      className={cn(
        "hidden text-end text-xs text-muted-foreground tabular-nums select-none in-data-thread-chat:block",
        props.className,
      )}
    >
      {formatDayAwareTimestamp(props.at, timestampFormat, undefined, undefined, m)}
    </span>
  );
}

/**
 * One timeline row of its speaker's reply, which stands on the wall like a page of text. The list
 * draws a turn as many rows: the first carries the face and the name.
 */
export function ThreadChatRow(props: {
  readonly reply: ChatReply | undefined;
  readonly speakers: ThreadSpeakers | null;
  readonly row: MessagesTimelineRow;
  readonly children: ReactNode;
}) {
  const { reply, speakers } = props;
  const speaker = reply === undefined ? undefined : speakers?.get(reply.speaker);
  if (reply === undefined || speaker === undefined) return props.children;
  return (
    <Reply
      reply={reply}
      speaker={speaker}
      amongOthers={speakers !== null && speakers.size > 1}
      row={props.row}
    >
      {props.children}
    </Reply>
  );
}

function Reply(props: {
  readonly reply: ChatReply;
  readonly speaker: ThreadSpeaker;
  readonly amongOthers: boolean;
  readonly row: MessagesTimelineRow;
  readonly children: ReactNode;
}) {
  const { reply, row } = props;
  const speaker = useReplySpeaker(props.speaker, reply);
  const { start, end } = reply;
  return (
    <div
      className={cn("flex items-start gap-2.5", end && "pb-3.5")}
      data-thread-speaker={reply.speaker}
    >
      <span className="w-7.5 shrink-0 sm:w-9.5" data-thread-face={start ? "" : undefined}>
        {start ? <ReplyFace reply={reply} speaker={props.speaker} /> : null}
      </span>
      <div className="min-w-0 flex-1" data-thread-reply={end ? "end" : ""}>
        {reply.speaker === HOST_MEMBER && start ? (
          <ThreadSpeakerName
            name={speaker.name}
            tone={speaker.tone}
            note={
              props.amongOthers ? (
                <T context="the thread's own model among several, on its messages">main</T>
              ) : null
            }
            className="pb-1"
          />
        ) : null}
        {props.children}
        {end && row.kind === "context-compaction" && !row.active ? (
          <ThreadChatTime at={row.createdAt} className="pb-1 text-start" />
        ) : null}
      </div>
    </div>
  );
}
