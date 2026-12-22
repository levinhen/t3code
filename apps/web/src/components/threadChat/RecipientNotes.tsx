import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { T, useGT, Var } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useMemberStatus, useThreadMemberFilter } from "~/state/threadMembers";
import { roomNameColor } from "../room/RoomSpeaker";
import { InlineButton } from "../ui/button";
import { memberRecipient, type Recipient } from "./recipients";
import { useRecipientSpeaker } from "./RecipientPicker";
import { HOST_MEMBER } from "./threadChat.logic";
import type { ThreadSpeaker } from "./threadSpeakers";
import type { ComposerRecipients } from "./useComposerRecipients";

function Name(props: { readonly speaker: Pick<ThreadSpeaker, "tone">; readonly children: string }) {
  return (
    <span className={cn("font-semibold", roomNameColor(props.speaker))}>{props.children}</span>
  );
}

function NamedNote(props: {
  readonly recipients: ComposerRecipients;
  readonly recipient: Recipient;
  readonly hidden: boolean;
}) {
  const { recipients, recipient } = props;
  const gt = useGT();
  const speaker = useRecipientSpeaker(recipients, recipient);
  const current = recipients.others.find((other) => other.member.key === recipient.key)?.member
    .currentThreadId;
  const status = useMemberStatus(
    current ? scopeThreadRef(recipients.threadRef.environmentId, current) : null,
  );
  const working = status !== null && status.phase !== "idle";
  const notes = [
    recipient.fresh && speaker.joined ? gt`won't remember your earlier conversation` : null,
    working && recipient.fresh ? gt`the earlier one keeps working` : null,
    working && !recipient.fresh
      ? status.steerable
        ? gt`still working, this goes in right away`
        : gt`still working, this goes next`
      : null,
    props.hidden ? gt`will be added to the filter` : null,
  ].filter((note) => note !== null);
  if (notes.length === 0) return null;
  return (
    <span>
      <Name speaker={speaker}>
        {recipient.fresh ? gt`New ${{ model: speaker.name }}` : speaker.name}
      </Name>{" "}
      {notes.join(" · ")}
    </span>
  );
}

function MentionNote(props: {
  readonly recipients: ComposerRecipients;
  readonly recipient: Recipient;
  readonly onAdd: () => void;
}) {
  const speaker = useRecipientSpeaker(props.recipients, props.recipient);
  return (
    <span className="flex items-baseline gap-2">
      <span>
        <T context="a model named in the middle of a message, which does not get it">
          <Var>
            <Name speaker={speaker}>{speaker.name}</Name>
          </Var>{" "}
          is only mentioned
        </T>
      </span>
      <InlineButton onClick={props.onAdd}>
        <T context="a button that also sends the message to a model it mentions">Send to it too</T>
      </InlineButton>
    </span>
  );
}

/** What the user would not expect about whom the draft goes to, under the draft. */
export function RecipientNotes(props: {
  readonly recipients: ComposerRecipients;
  readonly onChange: (named: ReadonlyArray<Recipient>) => void;
}) {
  const { recipients, onChange } = props;
  const { draft, host, others } = recipients;
  const gt = useGT();
  const filter = useThreadMemberFilter(recipients.threadRef);
  const hides = (key: string) => filter !== null && !filter.shown.includes(key);
  const { named } = draft;
  const toHost = named.length === 0 || named.some((recipient) => recipient.key === HOST_MEMBER);
  const shown = others.filter((speaker) => !hides(speaker.member.key));
  let hostNote: ReactNode = null;
  if (toHost && draft.body !== "" && hides(HOST_MEMBER))
    hostNote = (
      <span className="flex items-baseline gap-2">
        <span>
          <T context="the model a message goes to, which the thread's filter hides">
            Goes to{" "}
            <Var>
              <Name speaker={host}>{host.name}</Name>
            </Var>
            , who will be added to the filter
          </T>
        </span>
        {named.length < 2 && shown.length > 0 ? (
          <InlineButton
            onClick={() => onChange(shown.map((speaker) => memberRecipient(speaker.member)))}
          >
            {gt`Send to ${{ models: shown.map((speaker) => speaker.name).join(", ") }} instead`}
          </InlineButton>
        ) : null}
      </span>
    );
  return (
    <div
      className="flex flex-wrap gap-x-4 gap-y-0.5 pt-1.5 text-xs leading-5 text-muted-foreground empty:hidden"
      data-recipient-notes=""
    >
      {named.map((recipient) =>
        recipient.key === HOST_MEMBER ? null : (
          <NamedNote
            key={recipient.key}
            recipients={recipients}
            recipient={recipient}
            hidden={hides(recipient.key)}
          />
        ),
      )}
      {hostNote}
      {draft.mentioned.map((recipient) => (
        <MentionNote
          key={recipient.key}
          recipients={recipients}
          recipient={recipient}
          onAdd={() => onChange([...named, recipient])}
        />
      ))}
    </div>
  );
}
