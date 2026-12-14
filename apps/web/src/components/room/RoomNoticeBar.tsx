import { ROOM_NOTICE_MAX_BYTES, type RoomNotice, roomNoticeBytes } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { MegaphoneIcon, PencilIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

/** The notice being edited, and the revision the edit started from. */
export interface RoomNoticeDraft {
  readonly text: string;
  readonly revision: number;
}

/**
 * The room's notice under its header: what every member gets with each room message, which the
 * user and the members edit. An empty notice shows nothing until the user starts one.
 */
export function RoomNoticeBar(props: {
  readonly notice: RoomNotice;
  readonly canOperate: boolean;
  readonly draft: RoomNoticeDraft | null;
  readonly onDraftChange: (draft: RoomNoticeDraft | null) => void;
  readonly onSave: (text: string, expectedRevision: number) => Promise<boolean>;
}) {
  const { notice, draft } = props;
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState(false);

  if (draft === null) {
    if (notice.text.length === 0) return null;
    return (
      <div className="border-b px-4 py-2">
        <div className="mx-auto flex w-full max-w-3xl items-start gap-2 text-sm">
          <MegaphoneIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={gt`Room notice`}
            className={cn(
              "min-w-0 flex-1 cursor-pointer text-start whitespace-pre-wrap wrap-anywhere",
              !expanded && "line-clamp-2",
            )}
            onClick={() => setExpanded((current) => !current)}
          >
            {notice.text}
          </button>
          {props.canOperate ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => props.onDraftChange({ text: notice.text, revision: notice.revision })}
            >
              <PencilIcon aria-hidden />
              <T>Edit</T>
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  const unchanged = draft.text.trim() === notice.text;
  const bytes = roomNoticeBytes(draft.text);
  const tooLong = bytes > ROOM_NOTICE_MAX_BYTES;
  const save = async () => {
    if (saving || unchanged || tooLong) return;
    setSaving(true);
    // A change saved meanwhile is named below the editor, so saving replaces it knowingly.
    const saved = await props.onSave(draft.text, notice.revision);
    setSaving(false);
    if (saved) props.onDraftChange(null);
  };
  return (
    <div className="border-b px-4 py-2">
      <form
        className="mx-auto flex w-full max-w-3xl flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Textarea
          autoFocus
          value={draft.text}
          aria-invalid={tooLong || undefined}
          aria-label={gt`Room notice`}
          placeholder={gt`Compact shared index: who does what, branches, key files, shared-folder notes.`}
          onChange={(event) => props.onDraftChange({ ...draft, text: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === "Escape") props.onDraftChange(null);
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void save();
            }
          }}
        />
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            {tooLong ? (
              <span className="text-destructive">
                <T>
                  Too long for every thread to get whole. Move details into notes in the shared
                  folder and link them here.
                </T>
              </span>
            ) : notice.revision === draft.revision ? (
              <T>
                Threads in the task group get the notice on their next turn. Saving wakes no one.
              </T>
            ) : (
              <span className="text-warning-foreground">
                <T>
                  Someone changed the notice while you edited it. Saving replaces their version.
                </T>
              </span>
            )}
          </p>
          <span
            className={cn(
              "shrink-0 text-xs tabular-nums",
              tooLong ? "text-destructive" : "text-muted-foreground",
            )}
          >
            <T>
              <Var>{bytes}</Var> / <Var>{ROOM_NOTICE_MAX_BYTES}</Var> bytes
            </T>
          </span>
          <Button size="xs" variant="ghost" type="button" onClick={() => props.onDraftChange(null)}>
            <T>Cancel</T>
          </Button>
          <Button size="xs" type="submit" disabled={saving || unchanged || tooLong}>
            <T>Save</T>
          </Button>
        </div>
      </form>
    </div>
  );
}
