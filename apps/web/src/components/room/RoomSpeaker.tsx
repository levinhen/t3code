import { roomSpeakerLabel, roomTitlePrefix } from "@t3tools/client-runtime/state/room-presentation";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import type { ProviderInstanceEntry } from "~/providerInstances";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { type RoomModelCandidate, type RoomSpeaker } from "./room.logic";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

// Literal class names, so Tailwind finds them. Ordered so the first members differ the most.
const TONES = [
  { name: "text-sky-600 dark:text-sky-400", ring: "border-sky-500" },
  { name: "text-orange-600 dark:text-orange-400", ring: "border-orange-500" },
  { name: "text-emerald-600 dark:text-emerald-400", ring: "border-emerald-500" },
  { name: "text-fuchsia-600 dark:text-fuchsia-400", ring: "border-fuchsia-500" },
  { name: "text-amber-700 dark:text-amber-400", ring: "border-amber-500" },
  { name: "text-violet-600 dark:text-violet-400", ring: "border-violet-500" },
  { name: "text-teal-600 dark:text-teal-400", ring: "border-teal-500" },
  { name: "text-rose-600 dark:text-rose-400", ring: "border-rose-500" },
  { name: "text-lime-700 dark:text-lime-400", ring: "border-lime-500" },
  { name: "text-indigo-600 dark:text-indigo-400", ring: "border-indigo-500" },
] as const;

const toneOf = (tone: number | null) => (tone === null ? null : TONES[tone % TONES.length]!);

/** The text color of a member's name; plain for one no longer in the room. */
export function roomNameColor(speaker: Pick<RoomSpeaker, "tone">): string {
  return toneOf(speaker.tone)?.name ?? "text-foreground";
}

export interface AvatarSpeaker extends Pick<RoomSpeaker, "handle" | "tone"> {
  readonly provider:
    | Pick<
        ProviderInstanceEntry,
        "driverKind" | "displayName" | "accentColor" | "acpRegistryAgentId" | "acpRegistryIconUrl"
      >
    | undefined;
}

export function RoomAvatar(props: {
  readonly speaker: AvatarSpeaker;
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
        toneOf(props.speaker.tone)?.ring,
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
      <span className={cn("truncate", roomNameColor(props.speaker))}>
        {roomSpeakerLabel(props.speaker)}
      </span>
    </span>
  );
}

/**
 * A mention as a chip: the member's avatar and name, with its handle on hover. A handle no member
 * holds any more shows as `@handle`.
 */
export function RoomMentionPill(props: {
  readonly handle: string;
  readonly speaker: RoomSpeaker | undefined;
  readonly className?: string;
}) {
  const { speaker } = props;
  return (
    <SharedTooltipTrigger
      label={`@${props.handle}`}
      disabled={speaker === undefined}
      render={
        <span
          className={cn(
            "inline-flex max-w-64 items-center gap-1 rounded-full bg-secondary py-px pe-2 align-middle text-xs font-medium text-secondary-foreground",
            speaker === undefined ? "ps-2" : "ps-0.5",
            props.className,
          )}
        />
      }
    >
      {speaker === undefined ? (
        `@${props.handle}`
      ) : (
        <>
          <RoomAvatar speaker={speaker} size="xs" />
          <span className={cn("truncate", roomNameColor(speaker))}>
            {roomSpeakerLabel(speaker)}
          </span>
        </>
      )}
    </SharedTooltipTrigger>
  );
}

/** A model a mention can bring in, named like the member it would become. */
export function RoomModelChip(props: { readonly candidate: RoomModelCandidate }) {
  const { candidate } = props;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <RoomAvatar
        speaker={{ handle: candidate.name, provider: candidate.provider, tone: null }}
        size="sm"
      />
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
      <span className={cn("shrink-0 font-medium", roomNameColor(speaker))}>{speaker.name}</span>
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
              aria-label={gt`Mention ${{ name: roomSpeakerLabel(speaker) }}`}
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
