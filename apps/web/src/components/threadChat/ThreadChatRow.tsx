import { useAtomValue } from "@effect/atom-react";
import type { HandoffTimelineRun } from "@t3tools/client-runtime/handoff";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useMessages } from "gt-react";
import { type ReactNode, use } from "react";

import { cn } from "~/lib/utils";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { RoomAvatar, roomNameColor } from "../room/RoomSpeaker";
import { type ChatBubble, HOST_MEMBER, rowRunId } from "./threadChat.logic";
import { presentationAtom, type ThreadSpeaker, type ThreadSpeakers } from "./threadSpeakers";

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

function HostName(props: {
  readonly speaker: ThreadSpeaker;
  readonly run: HandoffTimelineRun | undefined;
  readonly environmentId: EnvironmentId;
}) {
  // An older turn keeps the name of the model that wrote it after the thread switched models.
  const { instanceId, model } = props.run?.modelSelection ?? props.speaker.member;
  const name = useAtomValue(
    presentationAtom(props.environmentId, instanceId, model),
    (presentation) => presentation?.label,
  );
  return (
    <ThreadSpeakerName
      name={name ?? props.speaker.name}
      tone={props.speaker.tone}
      note={<T context="the thread's own model among several, on its messages">main</T>}
      className="pb-1"
    />
  );
}

/** The time in a bubble's corner. Outside a chat of several models, rows show theirs on hover. */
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
  const { bubble, row } = props;
  const ctx = use(TimelineRowCtx);
  const speaker = bubble === undefined ? undefined : props.speakers?.get(bubble.speaker);
  if (bubble === undefined || speaker === undefined) return props.children;
  const { start, end } = bubble;
  const runId = rowRunId(row);
  const replied =
    row.kind === "assistant-meta" ||
    (row.kind === "message" && !row.message.streaming && row.showAssistantMeta);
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
            "relative min-w-0 max-w-[90%] overflow-x-clip bg-(--thread-chat-paper) px-3.5 sm:max-w-(--thread-chat-width)",
            // A turn's rows share one edge; a bubble of one row can hug its text.
            !(start && end) && "w-full",
            start && "rounded-t-(--thread-chat-radius) pt-2.5",
            // Stretched, since a last row shorter than the avatar would leave a gap above it.
            !start && "-mt-px self-stretch pt-px",
            end && "rounded-ee-(--thread-chat-radius) pb-1 shadow-xs/5",
            end && (bubble.faced ? "rounded-es-md" : "rounded-es-(--thread-chat-radius)"),
          )}
          data-thread-bubble={end ? "end" : ""}
        >
          {bubble.speaker === HOST_MEMBER && bubble.named && start ? (
            <HostName
              speaker={speaker}
              run={runId === null ? undefined : ctx.runs.find((run) => run.id === runId)}
              environmentId={ctx.activeThreadEnvironmentId}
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
