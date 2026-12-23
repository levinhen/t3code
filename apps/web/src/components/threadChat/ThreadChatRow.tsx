import { useAtomValue } from "@effect/atom-react";
import { T, useMessages } from "gt-react";
import { type ReactNode, use } from "react";

import { cn } from "~/lib/utils";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { RoomAvatar, roomNameColor } from "../room/RoomSpeaker";
import { type ChatBubble, HOST_MEMBER, memberKeyOf } from "./threadChat.logic";
import { hostSpeakersAtom, type ThreadSpeaker, type ThreadSpeakers } from "./threadSpeakers";

/** Who a bubble is from: the name in the member's color, then what sets it apart. */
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

/** The model that wrote a bubble: an older turn keeps its own after the thread switched models. */
function useBubbleSpeaker(speaker: ThreadSpeaker, bubble: ChatBubble): ThreadSpeaker {
  const ctx = use(TimelineRowCtx);
  const wrote =
    bubble.speaker === HOST_MEMBER && bubble.runId !== null
      ? ctx.runs.find((run) => run.id === bubble.runId)?.modelSelection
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

/** The time in a bubble's corner. Outside a chat, rows show theirs on hover. */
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
 * One timeline row inside its speaker's bubble. The list draws a turn as many rows, so each paints
 * its own slice: the first carries the name and the top corners, the last the avatar and the tail.
 */
export function ThreadChatRow(props: {
  readonly bubble: ChatBubble | undefined;
  readonly speakers: ThreadSpeakers | null;
  readonly row: MessagesTimelineRow;
  readonly children: ReactNode;
}) {
  const { bubble, speakers } = props;
  const speaker = bubble === undefined ? undefined : speakers?.get(bubble.speaker);
  if (bubble === undefined || speaker === undefined) return props.children;
  return (
    <Bubble
      bubble={bubble}
      speaker={speaker}
      amongOthers={speakers !== null && speakers.size > 1}
      row={props.row}
    >
      {props.children}
    </Bubble>
  );
}

function Bubble(props: {
  readonly bubble: ChatBubble;
  readonly speaker: ThreadSpeaker;
  readonly amongOthers: boolean;
  readonly row: MessagesTimelineRow;
  readonly children: ReactNode;
}) {
  const { bubble, row } = props;
  const speaker = useBubbleSpeaker(props.speaker, bubble);
  const { start, end } = bubble;
  const replied =
    row.kind === "assistant-meta" ||
    (row.kind === "message" && !row.message.streaming && row.showAssistantMeta);
  // A turn's rows share one edge. A bubble of one row hugs its text, unless what it holds takes
  // its width from the bubble.
  const hugs = start && end && (row.kind === "message" || row.kind === "event");
  return (
    <div
      className={cn("flex items-end gap-2", end && "pb-3.5")}
      data-thread-speaker={bubble.speaker}
    >
      <span className="flex w-7.5 shrink-0 justify-center sm:w-9.5">
        {bubble.faced && end ? (
          <RoomAvatar speaker={speaker} className="size-7.5 shadow-xs/5 sm:size-9.5" />
        ) : null}
      </span>
      {bubble.bare ? (
        <div className="min-w-0 flex-1">{props.children}</div>
      ) : (
        <div
          className={cn(
            "relative min-w-0 max-w-full overflow-x-clip bg-(--thread-chat-paper) px-3.5",
            hugs ? "has-data-member-work:w-full" : "w-full",
            start && "rounded-t-(--thread-chat-radius) pt-2.5",
            // Stretched, since a last row shorter than the avatar would leave a gap above it.
            !start && "-mt-px self-stretch pt-px",
            end && "rounded-ee-(--thread-chat-radius) pb-1 shadow-xs/5",
            end && (bubble.faced ? "rounded-es-md" : "rounded-es-(--thread-chat-radius)"),
          )}
          data-thread-bubble={end ? "end" : ""}
        >
          {bubble.speaker === HOST_MEMBER && bubble.named && start ? (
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
          {end && replied ? (
            <ThreadChatTime at={row.message.updatedAt} className="absolute end-3.5 bottom-3" />
          ) : null}
          {end && row.kind === "context-compaction" && !row.active ? (
            <ThreadChatTime at={row.createdAt} className="pb-1" />
          ) : null}
        </div>
      )}
    </div>
  );
}
