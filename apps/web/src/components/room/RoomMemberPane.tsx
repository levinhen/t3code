import type { EnvironmentId, OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon, XIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { ReadOnlyThreadTimeline } from "../chat/ReadOnlyThreadTimeline";
import { Button } from "../ui/button";
import { ignore, noAttachmentUrls, turnItemSourceFor } from "./RoomRunBlock";
import { type RoomSpeaker } from "./room.logic";
import { RoomAvatar, roomNameColor } from "./RoomSpeaker";

/**
 * A member's whole thread beside the room: every run, private ones included, as its own thread
 * shows them. Only the user sees it; members see each other only through room messages.
 */
export function RoomMemberPane(props: {
  readonly environmentId: EnvironmentId;
  readonly speaker: RoomSpeaker;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly onClose: () => void;
}) {
  const { speaker } = props;
  const gt = useGT();
  return (
    <aside
      className="hidden w-[min(34rem,45%)] shrink-0 flex-col border-s bg-background lg:flex"
      aria-label={gt("{name}'s thread", { name: speaker.name })}
      data-testid="room-member-pane"
    >
      <div className="flex h-(--workspace-header-height,3rem) shrink-0 items-center gap-2 border-b px-3">
        <RoomAvatar speaker={speaker} className="size-6" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className={cn("truncate text-sm font-medium", roomNameColor(speaker))}>
            {speaker.name}
          </span>
          {speaker.title === null ? null : (
            <span className="truncate text-xs text-muted-foreground">{speaker.title}</span>
          )}
        </div>
        <Link
          to="/$environmentId/$threadId"
          params={{ environmentId: props.environmentId, threadId: speaker.threadId }}
          className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <T>Open thread</T>
          <ExternalLinkIcon aria-hidden className="size-3" />
        </Link>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt("Close the member's thread")}
          onClick={props.onClose}
        >
          <XIcon aria-hidden />
        </Button>
      </div>
      {props.projection === null ? (
        <p className="p-4 text-sm text-muted-foreground">
          <T>This member's thread is not loaded. Open the thread to see it.</T>
        </p>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col" data-chat-canvas>
          <ReadOnlyThreadTimeline
            threadKey={`room-member-${speaker.threadId}`}
            projection={props.projection}
            historyControls={undefined}
            turnItemSource={turnItemSourceFor(props.environmentId)}
            attachmentUrls={noAttachmentUrls}
            onImageExpand={ignore}
            onFileOpen={ignore}
            renderHtmlRender={() => null}
          >
            {() => null}
          </ReadOnlyThreadTimeline>
        </div>
      )}
    </aside>
  );
}
