import type {
  RoomTimelineEntry,
  RoomTimelineMessage,
} from "@t3tools/client-runtime/state/room-timeline";
import { roomSystemGroupText } from "@t3tools/client-runtime/state/room-presentation";
import type { RoomViewState } from "@t3tools/client-runtime/state/rooms";
import type {
  EnvironmentId,
  ModelSelection,
  OrchestrationV2ThreadProjection,
  RoomMessage,
  ThreadId,
} from "@t3tools/contracts";
import { T, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { RoomMessageRow } from "./RoomMessageRow";
import { RoomRunBlock } from "./RoomRunBlock";
import type { RoomSpeaker } from "./room.logic";
import { RoomSpeakerGroup } from "./RoomSpeaker";

type SystemGroupEntry = Extract<RoomTimelineEntry, { readonly type: "system-group" }>;

/**
 * Joins, leaves and notice changes in a row as one line that opens to show each above it, so the
 * toggle stays put in a timeline that grows from the bottom.
 */
function RoomSystemGroup(props: {
  readonly entry: SystemGroupEntry;
  readonly renderMessage: (entry: RoomTimelineMessage) => ReactNode;
}) {
  const m = useMessages();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-3" data-testid="room-system-group">
      {open ? props.entry.messages.map(props.renderMessage) : null}
      <div className="flex flex-wrap items-center justify-center gap-2 text-center text-xs text-muted-foreground">
        <span>
          {roomSystemGroupText(
            props.entry.messages.map((item) => item.message),
            m,
          )}
        </span>
        <Button size="xs" variant="link" onClick={() => setOpen((current) => !current)}>
          {open ? (
            <T context="collapse room events folded into one line">Hide</T>
          ) : (
            <T context="expand room events folded into one line">Show</T>
          )}
        </Button>
      </div>
    </div>
  );
}

/**
 * The room's messages with its members' runs between them, as a chat: the user's messages on the
 * right, each member's turn on the left under its avatar. The list grows from the bottom, so a new
 * message stays in view without a scroll effect.
 */
export function RoomTimeline(props: {
  readonly environmentId: EnvironmentId;
  readonly room: RoomViewState;
  readonly entries: ReadonlyArray<RoomTimelineEntry>;
  readonly projectionOf: (threadId: ThreadId) => OrchestrationV2ThreadProjection | null;
  /** A member as the room names it; without a selection, by its thread's model now. */
  readonly speakerOf: (
    threadId: ThreadId,
    handle: string,
    selection: ModelSelection | null,
  ) => RoomSpeaker;
  /** The members now, which name the handles that messages mention. */
  readonly speakers: ReadonlyArray<RoomSpeaker>;
  /** Why a woken member has not started yet, or null when nothing holds it. */
  readonly waitingLabelOf: (threadId: ThreadId) => string | null;
  /** Mentions a member in the composer; absent when the user cannot post. */
  readonly onMention: ((handle: string) => void) | undefined;
  /** Puts an earlier version of the notice back; absent when the user cannot. */
  readonly onRestoreNotice: ((text: string) => void) | undefined;
  readonly canOperate: boolean;
  readonly hasEarlier: boolean;
  readonly loadingEarlier: boolean;
  readonly onLoadEarlier: () => void;
  readonly onReadWhole: (seq: number) => void;
  readonly onReply: (message: RoomMessage) => void;
  readonly onWake: (threadId: ThreadId, seq: number, type: "wake-blocked" | "wake-again") => void;
  readonly onShowBeside: (threadId: ThreadId) => void;
}) {
  const bySeq = new Map(props.room.messages.map((message) => [message.seq, message] as const));
  const handles = new Map<string, string>(
    props.room.members.map((member) => [member.threadId, member.handle]),
  );
  const speakerOfHandle = (handle: string) =>
    props.speakers.find((candidate) => candidate.handle === handle);
  // Only a member still in the room can be mentioned.
  const mentionOf = (threadId: ThreadId) => {
    const handle = handles.get(threadId);
    const { onMention } = props;
    return handle === undefined || onMention === undefined ? undefined : () => onMention(handle);
  };
  const renderMessage = (entry: RoomTimelineMessage) => (
    <RoomMessageRow
      key={entry.key}
      environmentId={props.environmentId}
      message={entry.message}
      replyTarget={entry.message.replyTo === null ? undefined : bySeq.get(entry.message.replyTo)}
      recipients={entry.recipients}
      speakerOf={speakerOfHandle}
      speakerOfThread={(threadId, handle) => props.speakerOf(threadId, handle, null)}
      notice={props.room.notice.text}
      onRestoreNotice={props.onRestoreNotice}
      waitingLabelOf={props.waitingLabelOf}
      canOperate={props.canOperate}
      onReadWhole={props.onReadWhole}
      onReply={props.onReply}
      onWake={props.onWake}
    />
  );
  return (
    <div
      className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto scrollbar-gutter-both"
      data-testid="room-timeline"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-4">
        {props.hasEarlier ? (
          <div className="flex justify-center">
            <Button
              size="xs"
              variant="ghost"
              disabled={props.loadingEarlier}
              onClick={props.onLoadEarlier}
            >
              {props.loadingEarlier ? <Spinner size="sm" /> : null}
              <T>Load earlier messages</T>
            </Button>
          </div>
        ) : null}
        {props.entries.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            <T>
              Ask the room something. Your message wakes the members you mention at its start, or
              every member when it starts with no mention.
            </T>
          </p>
        ) : null}
        {props.entries.map((entry) => {
          if (entry.type === "system-group") {
            return <RoomSystemGroup key={entry.key} entry={entry} renderMessage={renderMessage} />;
          }
          if (entry.type === "run") {
            return (
              <RoomRunBlock
                key={entry.key}
                environmentId={props.environmentId}
                entry={entry}
                projection={props.projectionOf(entry.threadId)}
                speaker={props.speakerOf(entry.threadId, entry.handle, entry.run.modelSelection)}
                onMention={mentionOf(entry.threadId)}
                renderPost={renderMessage}
                onShowBeside={props.onShowBeside}
              />
            );
          }
          const { author } = entry.message;
          if (author.type !== "agent") return renderMessage(entry);
          const run = props
            .projectionOf(author.threadId)
            ?.runs.find((candidate) => candidate.id === entry.message.sourceRunId);
          return (
            <RoomSpeakerGroup
              key={entry.key}
              onMention={mentionOf(author.threadId)}
              speaker={props.speakerOf(
                author.threadId,
                handles.get(author.threadId) ?? author.handle,
                run?.modelSelection ?? null,
              )}
            >
              {renderMessage(entry)}
            </RoomSpeakerGroup>
          );
        })}
      </div>
    </div>
  );
}
