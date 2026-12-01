import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  type RoomModelCandidate,
  type RoomSpeaker,
  roomSpeakerLabel,
  roomTitlePrefix,
} from "./room.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function RoomAvatar(props: {
  readonly speaker: Pick<RoomSpeaker, "handle" | "provider">;
  readonly size?: "xs" | "sm";
  readonly className?: string;
}) {
  const { provider } = props.speaker;
  const size = props.size ?? "md";
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full border bg-card",
        size === "xs" ? "size-4" : size === "sm" ? "size-5" : "size-8",
        props.className,
      )}
    >
      {provider === undefined ? (
        <span
          className={cn(
            "font-semibold text-muted-foreground uppercase",
            size === "md" ? "text-xs" : "text-4xs",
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
          iconClassName={size === "xs" ? "size-2.5" : size === "sm" ? "size-3" : "size-4.5"}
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

/** A model a mention can bring in, named like the member it would become. */
export function RoomModelChip(props: { readonly candidate: RoomModelCandidate }) {
  const { candidate } = props;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <RoomAvatar speaker={{ handle: candidate.name, provider: candidate.provider }} size="sm" />
      <span className="truncate">{candidate.name}</span>
    </span>
  );
}

function RoomSpeakerName(props: {
  readonly speaker: RoomSpeaker;
  readonly onMention: (() => void) | undefined;
}) {
  const { speaker } = props;
  const gt = useGT();
  const content = (
    <>
      <span className="shrink-0 font-medium text-foreground">{speaker.name}</span>
      {speaker.title === null ? null : (
        <span className="min-w-0 truncate text-muted-foreground">
          {`(${roomTitlePrefix(speaker.title)})`}
        </span>
      )}
    </>
  );
  const className = "flex min-w-0 max-w-full items-baseline gap-1 rounded-sm px-1 text-xs";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          props.onMention === undefined ? (
            <span className={className} />
          ) : (
            <button
              type="button"
              className={cn(className, "cursor-pointer hover:bg-accent/60")}
              aria-label={gt("Mention {name}", { name: roomSpeakerLabel(speaker) })}
              onClick={props.onMention}
            />
          )
        }
      >
        {content}
      </TooltipTrigger>
      <TooltipPopup>
        {speaker.title === null ? `@${speaker.handle}` : `@${speaker.handle} · ${speaker.title}`}
      </TooltipPopup>
    </Tooltip>
  );
}

/**
 * One member's turn in the room, chat style: its avatar beside the stack and its name above it.
 * The avatar sticks to the bottom of the view while a long stack scrolls past. Clicking either
 * mentions the member in the composer.
 */
export function RoomSpeakerGroup(props: {
  readonly speaker: RoomSpeaker;
  readonly onMention: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex gap-2">
      <div className="flex shrink-0 flex-col justify-end">
        {props.onMention === undefined ? (
          <RoomAvatar speaker={props.speaker} className="sticky bottom-0" />
        ) : (
          <button
            type="button"
            tabIndex={-1}
            aria-hidden
            className="sticky bottom-0 cursor-pointer rounded-full"
            onClick={props.onMention}
          >
            <RoomAvatar speaker={props.speaker} />
          </button>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <RoomSpeakerName speaker={props.speaker} onMention={props.onMention} />
        {props.children}
      </div>
    </div>
  );
}
