import type { RoomMember, RoomMentions, RoomPostKind, RoomState } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { PauseCircleIcon, SendHorizontalIcon, XIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";

import { composerRequiresModifier } from "~/composer-logic";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { ComposerBanner } from "../chat/ComposerBanner";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { applyMention, composerAudience, mentionQueryAt } from "./room.logic";

export interface RoomComposerReply {
  readonly seq: number;
  readonly author: string;
  /** The handle a reply to a member asks by default. */
  readonly mention: string | null;
}

/** Writes to the room: text, whom it asks, whether it only informs, and what it answers. */
export function RoomComposer(props: {
  readonly members: ReadonlyArray<RoomMember>;
  readonly state: RoomState;
  readonly disabled: boolean;
  readonly reply: RoomComposerReply | null;
  readonly onCancelReply: () => void;
  readonly onContinue: () => void;
  readonly onSend: (input: {
    readonly text: string;
    readonly kind: RoomPostKind;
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
  const [notifyOnly, setNotifyOnly] = useState(false);
  const [sending, setSending] = useState(false);
  const handles = props.members.map((member) => member.handle);
  const mentions = [
    ...new Set([
      ...picked.filter((handle) => handles.includes(handle)),
      ...(props.reply?.mention != null && handles.includes(props.reply.mention)
        ? [props.reply.mention]
        : []),
    ]),
  ];
  const query = mentionQueryAt(text, caret);
  const suggestions =
    query === null ? [] : handles.filter((handle) => handle.startsWith(query.query)).slice(0, 6);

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
      kind: notifyOnly ? "notify" : "request",
      mentions,
      replyTo: props.reply?.seq ?? null,
    });
    setSending(false);
    if (!sent) return;
    setText("");
    setCaret(0);
    setPicked([]);
    setNotifyOnly(false);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (suggestions.length > 0 && (event.key === "Tab" || event.key === "Enter")) {
      event.preventDefault();
      pickSuggestion(suggestions[0]!);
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
                      "Members used this round's wakes. Continue, or send a request to start a new round.",
                    )
                  : gt("The room is paused. Continue, or send a request to start a new round.")}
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
          {props.members.map((member) => {
            const on = mentions.includes(member.handle);
            return (
              <Button
                key={member.threadId}
                size="xs"
                variant={on ? "secondary" : "ghost-muted"}
                aria-pressed={on}
                disabled={props.disabled || notifyOnly}
                onClick={() => toggle(member.handle)}
              >
                {`@${member.handle}`}
              </Button>
            );
          })}
          <span
            className={cn("ms-auto text-muted-foreground", notifyOnly && "text-warning-foreground")}
          >
            {composerAudience({ mentions, notifyOnly, memberCount: props.members.length }, m)}
          </span>
        </div>
        <div className="relative">
          {suggestions.length > 0 ? (
            <div
              role="listbox"
              aria-label={gt("Members")}
              className="absolute bottom-full left-0 z-10 mb-1 flex min-w-40 flex-col rounded-md border bg-popover p-1 shadow-md"
            >
              {suggestions.map((handle) => (
                <Button
                  key={handle}
                  size="xs"
                  variant="ghost"
                  role="option"
                  aria-selected={false}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pickSuggestion(handle)}
                >
                  {`@${handle}`}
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
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <Switch
              checked={notifyOnly}
              disabled={props.disabled}
              onCheckedChange={(checked) => setNotifyOnly(Boolean(checked))}
            />
            <T>Notify only</T>
          </label>
          <Button
            size="sm"
            className="ms-auto"
            disabled={props.disabled || sending || text.trim().length === 0}
            onClick={() => void submit()}
          >
            <SendHorizontalIcon aria-hidden />
            {notifyOnly ? <T>Post</T> : <T>Send request</T>}
          </Button>
        </div>
      </div>
    </div>
  );
}
