import type { ThreadId } from "@t3tools/contracts";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import type { ProviderInstanceEntry } from "~/providerInstances";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { roomTitlePrefix } from "./room.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** Who speaks in the room: a member by its model, effort and thread, not by its handle. */
export interface RoomSpeaker {
  readonly threadId: ThreadId;
  readonly handle: string;
  /** Model and effort, such as "Opus 5.5 xh"; the handle when the model is unknown. */
  readonly name: string;
  readonly title: string | null;
  readonly provider: ProviderInstanceEntry | undefined;
}

export function RoomAvatar(props: { readonly speaker: RoomSpeaker; readonly className?: string }) {
  const { provider } = props.speaker;
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-full border bg-card",
        props.className,
      )}
    >
      {provider === undefined ? (
        <span className="text-xs font-semibold text-muted-foreground uppercase">
          {props.speaker.handle.slice(0, 1)}
        </span>
      ) : (
        <ProviderInstanceIcon
          driverKind={provider.driverKind}
          displayName={provider.displayName}
          accentColor={provider.accentColor}
          acpRegistryAgentId={provider.acpRegistryAgentId}
          acpRegistryIconUrl={provider.acpRegistryIconUrl}
          iconClassName="size-4.5"
        />
      )}
    </span>
  );
}

function RoomSpeakerName(props: { readonly speaker: RoomSpeaker }) {
  const { speaker } = props;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span className="flex min-w-0 max-w-full items-baseline gap-1 px-1 text-xs" />}
      >
        <span className="shrink-0 font-medium text-foreground">{speaker.name}</span>
        {speaker.title === null ? null : (
          <span className="min-w-0 truncate text-muted-foreground">
            {`(${roomTitlePrefix(speaker.title)})`}
          </span>
        )}
      </TooltipTrigger>
      <TooltipPopup>
        {speaker.title === null ? `@${speaker.handle}` : `@${speaker.handle} · ${speaker.title}`}
      </TooltipPopup>
    </Tooltip>
  );
}

/**
 * One member's turn in the room, chat style: its avatar beside the stack and its name above it.
 * The avatar sticks to the bottom of the view while a long stack scrolls past.
 */
export function RoomSpeakerGroup(props: {
  readonly speaker: RoomSpeaker;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex gap-2">
      <div className="flex shrink-0 flex-col justify-end">
        <RoomAvatar speaker={props.speaker} className="sticky bottom-0" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <RoomSpeakerName speaker={props.speaker} />
        {props.children}
      </div>
    </div>
  );
}
