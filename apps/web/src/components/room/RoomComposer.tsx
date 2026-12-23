import {
  composerAudience,
  matchesMentionQuery,
  mentionQueryAt,
  roomSpeakerLabel,
} from "@t3tools/client-runtime/state/room-presentation";
import {
  type ChatAttachment,
  ChatAttachmentId,
  type EnvironmentId,
  ROOM_MAX_INVITES,
  type RoomState,
  ThreadId,
  roomLeadingMentions,
} from "@t3tools/contracts";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import { EditorContent, type Editor, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { T, useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  PaperclipIcon,
  PauseCircleIcon,
  PlusIcon,
  SendHorizontalIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";

import { composerRequiresModifier } from "@t3tools/client-runtime/composer-shortcut-context";
import type { ComposerFileAttachment, ComposerImageAttachment } from "~/composerDraftStore";
import { useClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import {
  getUploadedAttachments,
  releaseAttachmentUpload,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "~/lib/attachmentUploadQueue";
import { cn, randomUUID } from "~/lib/utils";
import {
  classifyComposerAttachmentFile,
  composerFileAttachmentMimeType,
} from "../chat/composerAttachmentFiles";
import { ComposerBanner } from "../chat/ComposerBanner";
import { Button } from "../ui/button";
import { Menu, MenuCheckboxItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  type RoomComposerInvite,
  type RoomModelCandidate,
  type RoomSpeaker,
  roomInviteFor,
} from "./room.logic";
import {
  ROOM_MENTION_NODE,
  RoomMentionExtension,
  RoomMentionSpeakersContext,
} from "./RoomMentionNode";
import { RoomDraftFiles } from "./RoomAttachments";
import { RoomAvatar, RoomModelChip, roomNameColor, RoomSpeakerChip } from "./RoomSpeaker";

type DraftFile = ComposerImageAttachment | ComposerFileAttachment;

/** A file as the upload queue takes it: images the providers read as images, the rest as files. */
function draftFileOf(file: File): DraftFile {
  const id = ChatAttachmentId.make(randomUUID());
  return classifyComposerAttachmentFile(file) === "image"
    ? {
        type: "image",
        id,
        name: file.name || "image.png",
        mimeType: file.type,
        sizeBytes: file.size,
        previewUrl: URL.createObjectURL(file),
        file,
      }
    : {
        type: "file",
        id,
        name: file.name || "file",
        mimeType: composerFileAttachmentMimeType(file),
        sizeBytes: file.size,
        file,
      };
}

export interface RoomComposerReply {
  readonly seq: number;
  readonly author: string;
  /** The member a reply asks, whatever the text starts with. */
  readonly mention: string | null;
}

export interface RoomComposerHandle {
  /** Asks a member: puts its chip at the start of the message unless it is there already. */
  readonly mention: (handle: string) => void;
}

// Plain text with line breaks and undo; module scope keeps the extensions' identity stable.
const ROOM_EDITOR_EXTENSIONS = [
  StarterKit.configure({
    blockquote: false,
    bold: false,
    bulletList: false,
    code: false,
    codeBlock: false,
    dropcursor: false,
    gapcursor: false,
    heading: false,
    horizontalRule: false,
    italic: false,
    link: false,
    listItem: false,
    listKeymap: false,
    orderedList: false,
    strike: false,
    trailingNode: false,
    underline: false,
  }),
  RoomMentionExtension,
];

interface RoomDraft {
  /** The message as sent: each mention chip reads `@handle`. */
  readonly text: string;
  readonly chips: ReadonlyArray<string>;
  /**
   * The `@` mention being typed before the caret, with the document range it replaces; `leading`
   * when only mentions come before it, so it would ask the member it names.
   */
  readonly query: {
    readonly query: string;
    readonly from: number;
    readonly to: number;
    readonly leading: boolean;
  } | null;
}

const EMPTY_DRAFT: RoomDraft = { text: "", chips: [], query: null };

function readDraft(editor: Editor): RoomDraft {
  const chips: Array<string> = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === ROOM_MENTION_NODE) chips.push(String(node.attrs.handle));
  });
  const { selection } = editor.state;
  const { $from } = selection;
  // Chips and line breaks count one position each, like the placeholder character.
  const before = selection.empty
    ? $from.parent.textBetween(0, $from.parentOffset, undefined, "￼")
    : null;
  const token = before === null ? null : mentionQueryAt(before, before.length);
  const from = token === null ? 0 : $from.start() + token.start;
  const prefix = editor.state.doc.textBetween(0, from, "\n", (leaf) =>
    leaf.type.name === ROOM_MENTION_NODE ? `@${String(leaf.attrs.handle)}` : "",
  );
  return {
    text: editor.getText({ blockSeparator: "\n" }),
    chips,
    query:
      token === null
        ? null
        : {
            query: token.query,
            from,
            to: $from.pos,
            leading:
              prefix.trim().length === 0 || roomLeadingMentions(prefix).bodyStart === prefix.length,
          },
  };
}

const LEADING_SEPARATORS = /^[\s,，、]*/u;
const LEADING_TOKEN = /^@([A-Za-z0-9][A-Za-z0-9-]*)(?![A-Za-z0-9-])/u;

/** The chips and typed `@handle`s the message starts with, which ask members, by document range. */
function leadingMentionRanges(
  doc: ProseMirrorNode,
): ReadonlyArray<{ readonly handle: string; readonly from: number; readonly to: number }> {
  const ranges: Array<{ handle: string; from: number; to: number }> = [];
  const first = doc.firstChild;
  if (first === null || !first.isTextblock) return ranges;
  let ended = false;
  first.forEach((child, offset) => {
    if (ended) return;
    const start = offset + 1;
    if (child.type.name === ROOM_MENTION_NODE) {
      ranges.push({ handle: String(child.attrs.handle), from: start, to: start + 1 });
      return;
    }
    const text = child.isText ? (child.text ?? "") : null;
    if (text === null) {
      ended = true;
      return;
    }
    let index = 0;
    for (;;) {
      index += LEADING_SEPARATORS.exec(text.slice(index))![0].length;
      if (index >= text.length) return;
      const token = LEADING_TOKEN.exec(text.slice(index));
      if (token === null) {
        ended = true;
        return;
      }
      const from = start + index;
      ranges.push({ handle: token[1]!.toLowerCase(), from, to: from + token[0].length });
      index += token[0].length;
    }
  });
  return ranges;
}

/** Takes the member's mentions off the start of the message, with the space after each. */
function removeLeadingMention(view: EditorView, handle: string | null) {
  const { doc } = view.state;
  let tr = view.state.tr;
  for (const range of leadingMentionRanges(doc).toReversed()) {
    if (handle !== null && range.handle !== handle) continue;
    const spaced = doc.textBetween(range.to, Math.min(range.to + 1, doc.content.size)) === " ";
    tr = tr.delete(range.from, spaced ? range.to + 1 : range.to);
  }
  if (tr.docChanged) view.dispatch(tr);
}

type Suggestion =
  | { readonly type: "member"; readonly speaker: RoomSpeaker }
  | { readonly type: "model"; readonly candidate: RoomModelCandidate };

const MAX_SUGGESTIONS = 8;

/** Puts a mention chip and a space over `range`, or at the caret. */
function insertMention(
  view: EditorView,
  handle: string,
  range: { readonly from: number; readonly to: number } | null,
) {
  const { schema, selection } = view.state;
  const content = [schema.nodes[ROOM_MENTION_NODE]!.create({ handle }), schema.text(" ")];
  const { from, to } = range ?? selection;
  view.dispatch(view.state.tr.replaceWith(from, to, content).scrollIntoView());
  view.focus();
}

function clearDraft(view: EditorView) {
  const { doc, schema } = view.state;
  view.dispatch(view.state.tr.replaceWith(0, doc.content.size, schema.nodes.paragraph!.create()));
}

/**
 * Writes to the room. A mention is a chip that names the member and sends its handle; the ones the
 * message starts with ask those members, and later ones only refer to them. The line above says
 * whom the message wakes and edits those leading mentions, so the members need not all be listed.
 * Mentioning a model the room lacks, at the start, brings it in as a new member when it is sent.
 */
export function RoomComposer({
  ref,
  ...props
}: {
  readonly ref?: Ref<RoomComposerHandle>;
  readonly environmentId: EnvironmentId;
  /** The room's members, by the names the room shows them under. */
  readonly speakers: ReadonlyArray<RoomSpeaker>;
  /** Models a mention can bring in as new members, best first; none while the room cannot take them. */
  readonly findModels: (query: string) => ReadonlyArray<RoomModelCandidate>;
  readonly state: RoomState;
  readonly disabled: boolean;
  readonly reply: RoomComposerReply | null;
  readonly onCancelReply: () => void;
  readonly onContinue: () => void;
  readonly onStop?: (() => Promise<boolean>) | undefined;
  readonly onSend: (input: {
    readonly text: string;
    readonly replyTo: number | null;
    readonly attachments: ReadonlyArray<ChatAttachment>;
    readonly invites: ReadonlyArray<RoomComposerInvite>;
  }) => Promise<boolean>;
}) {
  const gt = useGT();
  const m = useMessages();
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const [draft, setDraft] = useState<RoomDraft>(EMPTY_DRAFT);
  /** Models picked from the `@` list; each one counts only while its chip leads the text. */
  const [invites, setInvites] = useState<ReadonlyArray<RoomComposerInvite>>([]);
  const [active, setActive] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [files, setFiles] = useState<ReadonlyArray<DraftFile>>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploads = useAttachmentUploadStore((state) => state.uploadsByImageId);
  const uploaded = getUploadedAttachments({ environmentId: props.environmentId, images: files });

  const handles = props.speakers.map((speaker) => speaker.handle);
  const leading = roomLeadingMentions(draft.text).mentions;
  const asked = leading === "all" ? [] : leading;
  const replied =
    props.reply?.mention != null && handles.includes(props.reply.mention)
      ? props.reply.mention
      : null;
  const liveInvites = invites.filter((invite) => draft.chips.includes(invite.speaker.handle));
  const sentInvites = liveInvites.filter((invite) => asked.includes(invite.speaker.handle));
  const recipients =
    leading === "all"
      ? []
      : [
          ...props.speakers.filter(
            (speaker) => asked.includes(speaker.handle) || speaker.handle === replied,
          ),
          ...sentInvites.map((invite) => invite.speaker),
        ];
  const query = draft.query !== null && draft.query.from !== dismissedAt ? draft.query : null;
  const suggestions: ReadonlyArray<Suggestion> =
    query === null
      ? []
      : [
          ...props.speakers
            .filter((speaker) => matchesMentionQuery(speaker, query.query))
            .slice(0, 6)
            .map((speaker) => ({ type: "member" as const, speaker })),
          ...(query.leading && liveInvites.length < ROOM_MAX_INVITES
            ? props.findModels(query.query)
            : []
          ).map((candidate) => ({ type: "model" as const, candidate })),
        ].slice(0, MAX_SUGGESTIONS);
  const highlighted = suggestions[Math.min(active, suggestions.length - 1)];

  const ask = (view: EditorView, handle: string) => {
    if (leadingMentionRanges(view.state.doc).some((range) => range.handle === handle)) return;
    insertMention(view, handle, { from: 1, to: 1 });
  };
  const insertChip = (
    view: EditorView,
    handle: string,
    range: { readonly from: number; readonly to: number } | null,
  ) => {
    insertMention(view, handle, range);
    setActive(0);
  };
  const pick = (
    view: EditorView,
    suggestion: Suggestion,
    range: { readonly from: number; readonly to: number },
  ) => {
    if (suggestion.type === "member") {
      insertChip(view, suggestion.speaker.handle, range);
      return;
    }
    const invite = roomInviteFor(
      suggestion.candidate,
      [...handles, ...liveInvites.map((entry) => entry.speaker.handle)],
      ThreadId.make(randomUUID()),
    );
    setInvites([...liveInvites, invite]);
    insertChip(view, invite.speaker.handle, range);
  };
  const addFiles = (list: ReadonlyArray<File>) => {
    const added = list.filter((file) => file.size > 0).map(draftFileOf);
    for (const file of added)
      startAttachmentUpload({ environmentId: props.environmentId, image: file });
    setFiles((current) => [...current, ...added]);
  };
  const dropFile = (file: DraftFile) => {
    releaseAttachmentUpload(file.id);
    if (file.type === "image") URL.revokeObjectURL(file.previewUrl);
  };
  const removeFile = (id: string) => {
    const file = files.find((candidate) => candidate.id === id);
    if (file !== undefined) dropFile(file);
    setFiles((current) => current.filter((candidate) => candidate.id !== id));
  };
  const submit = async (view: EditorView) => {
    const text = draft.text.trim();
    if (text.length === 0 || sending || props.disabled || uploaded === null) return;
    setSending(true);
    const sent = await props.onSend({
      text,
      replyTo: props.reply?.seq ?? null,
      attachments: uploaded,
      invites: sentInvites,
    });
    setSending(false);
    if (!sent) return;
    clearDraft(view);
    setInvites([]);
    // The room keeps its own copies, so the uploads can go.
    for (const file of files) dropFile(file);
    setFiles([]);
  };
  const onPaste = useStableCallback((event: ClipboardEvent): boolean => {
    const pasted = [...(event.clipboardData?.files ?? [])];
    if (pasted.length === 0 || props.disabled) return false;
    addFiles(pasted);
    return true;
  });
  const onKeyDown = useStableCallback((view: EditorView, event: KeyboardEvent): boolean => {
    if (event.isComposing || event.keyCode === 229) return false;
    if (highlighted !== undefined && query !== null) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const step = event.key === "ArrowDown" ? 1 : suggestions.length - 1;
        setActive((current) => (current + step) % suggestions.length);
        return true;
      }
      if (event.key === "Tab" || event.key === "Enter") {
        pick(view, highlighted, query);
        return true;
      }
      if (event.key === "Escape") {
        setDismissedAt(query.from);
        return true;
      }
    }
    if (event.key !== "Enter" || event.shiftKey || event.altKey) return false;
    if (composerRequiresModifier(sendShortcut, draft.text) && !event.metaKey && !event.ctrlKey) {
      return false;
    }
    void submit(view);
    return true;
  });
  const editor = useEditor(
    {
      extensions: ROOM_EDITOR_EXTENSIONS,
      editable: !props.disabled,
      enablePasteRules: false,
      editorProps: {
        attributes: {
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": gt`Message the members`,
          class: "max-h-64 min-h-17.5 overflow-y-auto px-3 py-1.5 outline-none wrap-anywhere",
        },
        handleKeyDown: (view, event) => onKeyDown(view, event),
        handlePaste: (_view, event) => onPaste(event),
      },
      onUpdate: ({ editor: updated }) => {
        setDraft(readDraft(updated));
        setActive(0);
      },
      onSelectionUpdate: ({ editor: updated }) => setDraft(readDraft(updated)),
    },
    [],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the Tiptap editor is created once; a closed room makes it read-only
  useEffect(() => {
    editor?.setEditable(!props.disabled);
  }, [editor, props.disabled]);
  useImperativeHandle(ref, () => ({
    mention: (handle) => {
      if (editor !== null) ask(editor.view, handle);
    },
  }));

  const [stopping, setStopping] = useState(false);
  const stop = async () => {
    if (props.onStop === undefined || stopping) return;
    setStopping(true);
    await props.onStop();
    setStopping(false);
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
                  ? gt`Members used this round's wakes. Continue, or send a message to start a new round.`
                  : gt`The discussion is paused. Continue, or send a message to start a new round.`}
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
              {gt`Replying to #${{ seq: props.reply.seq }} from ${{ author: props.reply.author }}`}
            </span>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Cancel reply`}
              onClick={props.onCancelReply}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        ) : null}
        <div className="flex min-w-0 flex-wrap items-center gap-1 text-xs">
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={props.disabled || props.speakers.length === 0}
                />
              }
            >
              <T context="the room members a message asks">To:</T>
              {recipients.length === 0 ? (
                <span className="text-foreground">{gt`everyone`}</span>
              ) : null}
              <ChevronDownIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup side="top" align="start" className="max-w-96">
              <MenuCheckboxItem
                checked={recipients.length === 0}
                onCheckedChange={() => {
                  if (editor !== null) removeLeadingMention(editor.view, null);
                }}
              >
                <T>Everyone</T>
              </MenuCheckboxItem>
              <MenuSeparator />
              {props.speakers.map((speaker) => (
                <MenuCheckboxItem
                  key={speaker.threadId}
                  checked={recipients.includes(speaker)}
                  disabled={speaker.handle === replied}
                  onCheckedChange={(checked) => {
                    if (editor === null) return;
                    if (checked) ask(editor.view, speaker.handle);
                    else removeLeadingMention(editor.view, speaker.handle);
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <RoomAvatar speaker={speaker} size="sm" />
                    <span className="flex min-w-0 flex-col">
                      <span className={cn("truncate", roomNameColor(speaker))}>{speaker.name}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {speaker.title === null
                          ? `@${speaker.handle}`
                          : `${speaker.title} · @${speaker.handle}`}
                      </span>
                    </span>
                  </span>
                </MenuCheckboxItem>
              ))}
            </MenuPopup>
          </Menu>
          {recipients.map((speaker) => (
            <span
              key={speaker.threadId}
              className="inline-flex max-w-64 min-w-0 items-center gap-0.5 rounded-full bg-secondary ps-0.5 text-secondary-foreground"
            >
              {handles.includes(speaker.handle) ? null : (
                <PlusIcon aria-hidden className="ms-1 size-3 shrink-0 text-muted-foreground" />
              )}
              <RoomSpeakerChip speaker={speaker} />
              {speaker.handle === replied && !asked.includes(speaker.handle) ? (
                <span className="pe-2" />
              ) : (
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Remove ${{ name: roomSpeakerLabel(speaker) }}`}
                  disabled={props.disabled}
                  onClick={() => {
                    if (editor !== null) removeLeadingMention(editor.view, speaker.handle);
                  }}
                >
                  <XIcon aria-hidden />
                </Button>
              )}
            </span>
          ))}
          {recipients.length === 0 ? (
            <span className="ms-auto text-muted-foreground">
              {composerAudience(props.speakers.length, m)}
            </span>
          ) : null}
        </div>
        <div className="relative">
          {suggestions.length > 0 ? (
            <div
              role="listbox"
              aria-label={gt`Members`}
              className="absolute bottom-full left-0 z-10 mb-1 flex max-w-full min-w-40 flex-col rounded-md border bg-popover p-1 shadow-md"
            >
              {suggestions.map((suggestion) => (
                <Button
                  key={
                    suggestion.type === "member"
                      ? suggestion.speaker.threadId
                      : suggestion.candidate.key
                  }
                  size="xs"
                  variant={suggestion === highlighted ? "secondary" : "ghost"}
                  className="justify-start"
                  role="option"
                  aria-selected={suggestion === highlighted}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    if (editor !== null && query !== null) pick(editor.view, suggestion, query);
                  }}
                >
                  {suggestion.type === "member" ? (
                    <>
                      <RoomSpeakerChip speaker={suggestion.speaker} />
                      <span className="shrink-0 text-muted-foreground">
                        {`@${suggestion.speaker.handle}`}
                      </span>
                    </>
                  ) : (
                    <>
                      <RoomModelChip candidate={suggestion.candidate} />
                      <span className="shrink-0 text-muted-foreground">
                        <T context="a model the room does not have yet; mentioning it adds one">
                          new member
                        </T>
                      </span>
                    </>
                  )}
                </Button>
              ))}
            </div>
          ) : null}
          <div
            className={cn(
              "relative rounded-lg border border-input bg-background text-base text-foreground shadow-xs/5 ring-ring/24 transition-shadow focus-within:border-ring focus-within:ring-3 focus-within:ring-inset sm:text-sm dark:bg-input/32",
              props.disabled && "opacity-64",
            )}
          >
            {draft.text.length === 0 ? (
              <span className="pointer-events-none absolute start-3 top-1.5 text-muted-foreground">
                {props.disabled
                  ? gt`This notice board is read-only.`
                  : gt`Message the members. Type @ to ask one of them or add a model.`}
              </span>
            ) : null}
            <RoomMentionSpeakersContext
              value={[...props.speakers, ...invites.map((invite) => invite.speaker)]}
            >
              <EditorContent editor={editor} />
            </RoomMentionSpeakersContext>
          </div>
        </div>
        {files.length === 0 ? null : (
          <RoomDraftFiles
            files={files.map((file) => ({
              id: file.id,
              name: file.name,
              previewUrl: file.type === "image" ? file.previewUrl : null,
            }))}
            uploads={uploads}
            onRemove={removeFile}
          />
        )}
        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            aria-hidden
            tabIndex={-1}
            onChange={(event) => {
              addFiles([...(event.target.files ?? [])]);
              event.target.value = "";
            }}
          />
          <Button
            size="icon-sm"
            variant="ghost-muted"
            disabled={props.disabled}
            aria-label={gt`Attach files`}
            onClick={() => fileInputRef.current?.click()}
          >
            <PaperclipIcon aria-hidden />
          </Button>
          <div className="ms-auto flex items-center gap-2">
            {props.onStop === undefined ? null : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="sm"
                      variant="destructive-outline"
                      disabled={stopping}
                      onClick={() => void stop()}
                    />
                  }
                >
                  <SquareIcon aria-hidden fill="currentColor" />
                  <T>Stop discussion</T>
                </TooltipTrigger>
                <TooltipPopup>
                  <T>Stop current replies and pause the discussion. Private turns keep running.</T>
                </TooltipPopup>
              </Tooltip>
            )}
            <Button
              size="sm"
              disabled={
                props.disabled || sending || draft.text.trim().length === 0 || uploaded === null
              }
              onClick={() => {
                if (editor !== null) void submit(editor.view);
              }}
            >
              <SendHorizontalIcon aria-hidden />
              <T>Send</T>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
