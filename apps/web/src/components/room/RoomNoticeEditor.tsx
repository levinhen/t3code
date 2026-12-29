import { ROOM_NOTICE_MAX_BYTES, type RoomNotice, roomNoticeBytes } from "@t3tools/contracts/room";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import type { RoomNoticeDraft } from "~/state/rooms";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

/** Edits a room's notice; its footer wraps, so it fits a narrow panel. */
export function RoomNoticeEditor(props: {
  readonly notice: RoomNotice;
  readonly draft: RoomNoticeDraft;
  /** Off for a draft found on opening the panel, which must not take the focus. */
  readonly autoFocus: boolean;
  readonly onDraftChange: (draft: RoomNoticeDraft | null) => void;
  readonly onSave: (text: string, expectedRevision: number) => Promise<boolean>;
}) {
  const { notice, draft } = props;
  const gt = useGT();
  const [saving, setSaving] = useState(false);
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
    <form
      className="flex w-full flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Textarea
        autoFocus={props.autoFocus}
        value={draft.text}
        aria-invalid={tooLong || undefined}
        aria-label={gt`Notice`}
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
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 grow basis-64 text-xs text-muted-foreground">
          {tooLong ? (
            <span className="text-destructive">
              <T>
                Too long for every thread to get whole. Move details into notes in the shared folder
                and link them here.
              </T>
            </span>
          ) : notice.revision === draft.revision ? (
            <T>Threads in the task group get the notice on their next turn. Saving wakes no one.</T>
          ) : (
            <span className="text-warning-foreground">
              <T>Someone changed the notice while you edited it. Saving replaces their version.</T>
            </span>
          )}
        </p>
        <span
          className={cn(
            "me-auto shrink-0 text-xs tabular-nums",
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
  );
}
