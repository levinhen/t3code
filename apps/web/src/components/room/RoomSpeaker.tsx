import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { type RoomSpeaker, roomSpeakerLabel, roomTitlePrefix } from "./room.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function RoomAvatar(props: {
  readonly speaker: RoomSpeaker;
  readonly size?: "sm";
  readonly className?: string;
}) {
  const { provider } = props.speaker;
  const small = props.size === "sm";
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full border bg-card",
        small ? "size-5" : "size-8",
        props.className,
      )}
    >
      {provider === undefined ? (
        <span
          className={cn(
            "font-semibold text-muted-foreground uppercase",
            small ? "text-3xs" : "text-xs",
          )}
        >
          {props.speaker.handle.slice(0, 1)}
        </span>
      ) : (
        <ProviderInstanceIcon
          driverKind={provider.driverKind}
          displayName={provider.displayName}
          accentColor={provider.accentColor}
          acpRegistryAgentId={provider.acpRegistryAgentId}
          acpRegistryIconUrl={provider.acpRegistryIconUrl}
          iconClassName={small ? "size-3" : "size-4.5"}
        />
      )}
    </span>
  );
}

/** A member where a line names it, such as the composer's recipients: avatar and name. */
export function RoomSpeakerChip(props: { readonly speaker: RoomSpeaker }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <RoomAvatar speaker={props.speaker} size="sm" />
      <span className="truncate">{roomSpeakerLabel(props.speaker)}</span>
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
