import type { RoomTimelineEntry } from "@t3tools/client-runtime/state/room-timeline";
import type { RoomViewState } from "@t3tools/client-runtime/state/rooms";
import type {
  EnvironmentId,
  OrchestrationV2ThreadProjection,
  RoomMessage,
  ThreadId,
} from "@t3tools/contracts";
import { T } from "gt-react";

import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { RoomMessageRow } from "./RoomMessageRow";
import { RoomRunBlock } from "./RoomRunBlock";

/**
 * The room's messages with its members' runs between them. The list grows from the bottom, so a
 * new message stays in view without a scroll effect.
 */
export function RoomTimeline(props: {
  readonly environmentId: EnvironmentId;
  readonly room: RoomViewState;
  readonly entries: ReadonlyArray<RoomTimelineEntry>;
  readonly projectionOf: (threadId: ThreadId) => OrchestrationV2ThreadProjection | null;
  readonly canOperate: boolean;
  readonly hasEarlier: boolean;
  readonly loadingEarlier: boolean;
  readonly onLoadEarlier: () => void;
  readonly onReadWhole: (seq: number) => void;
  readonly onReply: (message: RoomMessage) => void;
  readonly onWake: (threadId: ThreadId, seq: number, type: "wake-blocked" | "wake-again") => void;
}) {
  const bySeq = new Map(props.room.messages.map((message) => [message.seq, message] as const));
  const handles = new Map<string, string>(
    props.room.members.map((member) => [member.threadId, member.handle]),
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
              Ask the room something. Your message wakes the members you mention, or every member
              when you mention no one.
            </T>
          </p>
        ) : null}
        {props.entries.map((entry) =>
          entry.type === "message" ? (
            <RoomMessageRow
              key={entry.key}
              environmentId={props.environmentId}
              message={entry.message}
              replyTarget={
                entry.message.replyTo === null ? undefined : bySeq.get(entry.message.replyTo)
              }
              recipients={entry.recipients}
              currentHandle={handles.get(entry.message.systemArgs?.threadId ?? "")}
              canOperate={props.canOperate}
              onReadWhole={props.onReadWhole}
              onReply={props.onReply}
              onWake={props.onWake}
            />
          ) : (
            <RoomRunBlock
              key={entry.key}
              environmentId={props.environmentId}
              entry={entry}
              projection={props.projectionOf(entry.threadId)}
            />
          ),
        )}
      </div>
    </div>
  );
}
