import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useMemberStatus } from "~/state/threadMembers";
import { RoomAvatar, roomNameColor } from "../room/RoomSpeaker";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuTrigger,
} from "../ui/menu";
import { memberRecipient, type Recipient, toggleRecipient } from "./recipients";
import { HOST_MEMBER } from "./threadChat.logic";
import { presentationAtom, type ThreadSpeaker } from "./threadSpeakers";
import type { ComposerRecipients } from "./useComposerRecipients";

/** The name and face of a model the draft names, which may not have joined the thread yet. */
export function useRecipientSpeaker(
  recipients: ComposerRecipients,
  recipient: Pick<Recipient, "key" | "instanceId" | "model">,
): Pick<ThreadSpeaker, "name" | "handle" | "tone" | "provider"> & { readonly joined: boolean } {
  const { host, others, threadRef } = recipients;
  const presentation = useAtomValue(
    presentationAtom(threadRef.environmentId, recipient.instanceId, recipient.model),
  );
  const speaker =
    recipient.key === HOST_MEMBER
      ? host
      : others.find((other) => other.member.key === recipient.key);
  if (speaker !== undefined) return { ...speaker, joined: true };
  const name = presentation?.label ?? recipient.model;
  return {
    name,
    handle: name,
    tone: others.length + 6,
    provider:
      presentation === null
        ? undefined
        : { ...presentation, displayName: presentation.providerDisplayName },
    joined: false,
  };
}

function RecipientFace(props: {
  readonly recipients: ComposerRecipients;
  readonly recipient: Recipient;
}) {
  const speaker = useRecipientSpeaker(props.recipients, props.recipient);
  return (
    <span className="-ms-3.5 flex rounded-full ring-2 ring-card first:ms-0 max-sm:-ms-5">
      <RoomAvatar speaker={speaker} className={cn(props.recipient.fresh && "border-dashed")} />
    </span>
  );
}

/** What picking a model means for it now. */
function ChoiceNote(props: {
  readonly environmentId: EnvironmentId;
  readonly speaker: ThreadSpeaker;
  readonly fresh: boolean;
}) {
  const { key, currentThreadId } = props.speaker.member;
  const status = useMemberStatus(
    props.fresh || currentThreadId === null
      ? null
      : scopeThreadRef(props.environmentId, currentThreadId),
  );
  if (key === HOST_MEMBER) return <T>Main model, answers when you name no one</T>;
  if (props.fresh) return <T>Won't remember your earlier conversation, good for a second look</T>;
  if (status === null || status.phase === "idle") return <T>Picks up where you left off</T>;
  return status.steerable ? (
    <T>Still working, this goes in right away</T>
  ) : (
    <T>Still working, this goes next</T>
  );
}

function Choice(props: {
  readonly environmentId: EnvironmentId;
  readonly speaker: ThreadSpeaker;
  readonly fresh?: boolean;
  readonly named: ReadonlyArray<Recipient>;
  readonly onChange: (named: ReadonlyArray<Recipient>) => void;
}) {
  const { speaker, named } = props;
  const fresh = props.fresh === true;
  const gt = useGT();
  const choice = memberRecipient(speaker.member, fresh);
  return (
    <MenuCheckboxItem
      indicatorPlacement="end"
      checked={named.some(
        (recipient) => recipient.key === choice.key && recipient.fresh === choice.fresh,
      )}
      onCheckedChange={() => props.onChange(toggleRecipient(named, choice))}
    >
      <span className="flex min-w-0 items-center gap-2.5 py-1">
        <RoomAvatar speaker={speaker} size="sm" className={cn(fresh && "border-dashed")} />
        <span className="flex min-w-0 flex-col">
          <span className={cn("truncate font-semibold", roomNameColor(speaker))}>
            {fresh ? gt`New ${{ model: speaker.name }}` : speaker.name}
          </span>
          <span className="text-xs text-muted-foreground">
            <ChoiceNote environmentId={props.environmentId} speaker={speaker} fresh={fresh} />
          </span>
        </span>
      </span>
    </MenuCheckboxItem>
  );
}

/**
 * The faces of the models the draft goes to, left of what the user types. Opening them ticks
 * models on and off, which writes and erases the same leading names the user can type.
 */
export function RecipientPicker(props: {
  readonly recipients: ComposerRecipients;
  readonly disabled: boolean;
  readonly onChange: (named: ReadonlyArray<Recipient>) => void;
  readonly onClosed: () => void;
}) {
  const { recipients } = props;
  const { host, others, draft } = recipients;
  const { environmentId }: ScopedThreadRef = recipients.threadRef;
  const gt = useGT();
  const shown = draft.named.length === 0 ? [memberRecipient(host.member)] : draft.named;
  const nameOf = (recipient: Recipient) => {
    const speaker =
      recipient.key === HOST_MEMBER
        ? host
        : others.find((other) => other.member.key === recipient.key);
    const name = speaker?.name ?? recipient.model;
    return recipient.fresh ? gt`New ${{ model: name }}` : name;
  };
  const choice = { environmentId, named: draft.named, onChange: props.onChange };
  return (
    <Menu
      onOpenChangeComplete={(open) => {
        if (!open) props.onClosed();
      }}
    >
      <MenuTrigger
        render={
          <button
            type="button"
            className="group relative flex h-8 shrink-0 cursor-pointer rounded-full outline-none after:absolute after:-inset-0.5 after:rounded-full focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset disabled:cursor-default pointer-coarse:before:absolute pointer-coarse:before:-inset-1.5"
          />
        }
        disabled={props.disabled}
        aria-label={gt`Send to ${{ models: shown.map(nameOf).join(", ") }}. Choose models`}
        data-recipient-picker=""
      >
        {shown.map((recipient) => (
          <RecipientFace key={recipient.key} recipients={recipients} recipient={recipient} />
        ))}
        <span className="absolute -end-0.5 -bottom-0.5 flex size-3.5 items-center justify-center rounded-full bg-foreground text-background ring-2 ring-card">
          <ChevronDownIcon
            aria-hidden
            strokeWidth={3}
            className="size-2.5 transition-transform group-data-popup-open:rotate-180"
          />
        </span>
      </MenuTrigger>
      <MenuPopup side="top" align="start" sideOffset={8} finalFocus={false}>
        <MenuGroup>
          <MenuGroupLabel>
            <T context="heading of a menu that picks which models get the message">Send to</T>
          </MenuGroupLabel>
          {others.map((speaker) => (
            <Choice key={speaker.member.key} speaker={speaker} {...choice} />
          ))}
          <Choice speaker={host} {...choice} />
          {others.map((speaker) => (
            <Choice key={`new:${speaker.member.key}`} speaker={speaker} fresh {...choice} />
          ))}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
