import type { RoomMentions, RoomState } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { PauseCircleIcon, SendHorizontalIcon, XIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";

import { composerRequiresModifier } from "~/composer-logic";
import { useClientSettings } from "~/hooks/useSettings";
import { ComposerBanner } from "../chat/ComposerBanner";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  applyMention,
  composerAudience,
  matchesMentionQuery,
  mentionQueryAt,
  type RoomSpeaker,
  roomSpeakerLabel,
  typedMentions,
} from "./room.logic";
import { RoomSpeakerChip } from "./RoomSpeaker";

export interface RoomComposerReply {
  readonly seq: number;
  readonly author: string;
  /** The handle a reply to a member asks by default. */
  readonly mention: string | null;
}

/** Writes to the room: text, whom it asks, and what it answers. */
export function RoomComposer(props: {
  /** The room's members, by the names the room shows them under. */
  readonly speakers: ReadonlyArray<RoomSpeaker>;
  readonly state: RoomState;
  readonly disabled: boolean;
  readonly reply: RoomComposerReply | null;
  readonly onCancelReply: () => void;
  readonly onContinue: () => void;
  readonly onSend: (input: {
    readonly text: string;
    readonly mentions: RoomMentions;
    readonly replyTo: number | null;
  }) => Promise<boolean>;
}) {
  const gt = useGT();
  const m = useMessages();
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [picked, setPicked] = useState<ReadonlyArray<string>>([]);
  const [sending, setSending] = useState(false);
  const handles = props.speakers.map((speaker) => speaker.handle);
  const mentions = [
    ...new Set([
      ...picked.filter((handle) => handles.includes(handle)),
      ...typedMentions(text, handles),
      ...(props.reply?.mention != null && handles.includes(props.reply.mention)
        ? [props.reply.mention]
        : []),
    ]),
  ];
  const query = mentionQueryAt(text, caret);
  const suggestions =
    query === null
      ? []
      : props.speakers.filter((speaker) => matchesMentionQuery(speaker, query.query)).slice(0, 6);

  const toggle = (handle: string) =>
    setPicked((current) =>
      current.includes(handle) ? current.filter((value) => value !== handle) : [...current, handle],
    );
  const pickSuggestion = (handle: string) => {
    const next = applyMention(text, caret, handle);
    if (next === null) return;
    setText(next.text);
    setCaret(next.caret);
    if (!picked.includes(handle)) setPicked((current) => [...current, handle]);
    textareaRef.current?.focus();
  };
  const submit = async () => {
    const trimmed = text.trim();
    if (trimmed.length === 0 || sending || props.disabled) return;
    setSending(true);
    const sent = await props.onSend({
      text: trimmed,
      mentions,
      replyTo: props.reply?.seq ?? null,
    });
    setSending(false);
    if (!sent) return;
    setText("");
    setCaret(0);
    setPicked([]);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (suggestions.length > 0 && (event.key === "Tab" || event.key === "Enter")) {
      event.preventDefault();
      pickSuggestion(suggestions[0]!.handle);
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || event.altKey) return;
    if (composerRequiresModifier(sendShortcut, text) && !event.metaKey && !event.ctrlKey) return;
    event.preventDefault();
    void submit();
  };

  const paused = props.state.status === "open" && props.state.pausedAt !== null;
  return (
    <div className="shrink-0 border-t bg-background px-4 pt-2 pb-3">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
        {paused ? (
          <ComposerBanner.Root variant="warning" density="comfortable" detached>
            <ComposerBanner.Row>
              <ComposerBanner.Icon>
                <PauseCircleIcon />
              </ComposerBanner.Icon>
              <ComposerBanner.Content>
                {props.state.pauseReason === "budget"
                  ? gt(
                      "Members used this round's wakes. Continue, or send a message to start a new round.",
                    )
                  : gt("The room is paused. Continue, or send a message to start a new round.")}
              </ComposerBanner.Content>
              {props.disabled ? null : (
                <ComposerBanner.Actions>
                  <Button size="xs" variant="ghost" onClick={props.onContinue}>
                    <T>Continue</T>
                  </Button>
                </ComposerBanner.Actions>
              )}
            </ComposerBanner.Row>
          </ComposerBanner.Root>
        ) : null}
        {props.reply !== null ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>
              {gt("Replying to #{seq} from {author}", {
                seq: props.reply.seq,
                author: props.reply.author,
              })}
            </span>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Cancel reply")}
              onClick={props.onCancelReply}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-1 text-xs">
          <span className="text-muted-foreground">
            <T context="the room members a message asks">To:</T>
          </span>
          {props.speakers.map((speaker) => {
            const on = mentions.includes(speaker.handle);
            return (
              <Tooltip key={speaker.threadId}>
                <TooltipTrigger
                  render={
                    <Button
                      size="xs"
                      variant={on ? "secondary" : "ghost-muted"}
                      className="max-w-64"
                      aria-pressed={on}
                      disabled={props.disabled}
                      onClick={() => toggle(speaker.handle)}
                    />
                  }
                >
                  <RoomSpeakerChip speaker={speaker} />
                </TooltipTrigger>
                <TooltipPopup>
                  {speaker.title === null
                    ? `@${speaker.handle}`
                    : `@${speaker.handle} · ${speaker.title}`}
                </TooltipPopup>
              </Tooltip>
            );
          })}
          <span className="ms-auto text-muted-foreground">
            {composerAudience(
              {
                names: props.speakers
                  .filter((speaker) => mentions.includes(speaker.handle))
                  .map(roomSpeakerLabel),
                memberCount: props.speakers.length,
              },
              m,
            )}
          </span>
        </div>
        <div className="relative">
          {suggestions.length > 0 ? (
            <div
              role="listbox"
              aria-label={gt("Members")}
              className="absolute bottom-full left-0 z-10 mb-1 flex max-w-full min-w-40 flex-col rounded-md border bg-popover p-1 shadow-md"
            >
              {suggestions.map((speaker) => (
                <Button
                  key={speaker.threadId}
                  size="xs"
                  variant="ghost"
                  className="justify-start"
                  role="option"
                  aria-selected={false}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pickSuggestion(speaker.handle)}
                >
                  <RoomSpeakerChip speaker={speaker} />
                  <span className="shrink-0 text-muted-foreground">{`@${speaker.handle}`}</span>
                </Button>
              ))}
            </div>
          ) : null}
          <Textarea
            ref={textareaRef}
            value={text}
            disabled={props.disabled}
            aria-label={gt("Message the room")}
            placeholder={
              props.disabled
                ? gt("This room is read-only.")
                : gt("Message the room. Type @ to ask a member.")
            }
            onChange={(event) => {
              setText(event.target.value);
              setCaret(event.target.selectionStart);
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
          />
        </div>
        <div className="flex justify-end">
          <Button
            size="sm"
            disabled={props.disabled || sending || text.trim().length === 0}
            onClick={() => void submit()}
          >
            <SendHorizontalIcon aria-hidden />
            <T>Send</T>
          </Button>
        </div>
      </div>
    </div>
  );
}
