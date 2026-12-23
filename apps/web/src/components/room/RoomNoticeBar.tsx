import type { RoomNotice } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { MegaphoneIcon, PencilIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import type { RoomNoticeDraft } from "~/state/rooms";
import { Button } from "../ui/button";
import { RoomNoticeEditor } from "./RoomNoticeEditor";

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

  if (draft === null) {
    if (notice.text.length === 0) return null;
    return (
      <div className="border-b px-4 py-2">
        <div className="mx-auto flex w-full max-w-3xl items-start gap-2 text-sm">
          <MegaphoneIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={gt`Notice`}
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

  return (
    <div className="border-b px-4 py-2">
      <div className="mx-auto w-full max-w-3xl">
        <RoomNoticeEditor
          notice={notice}
          draft={draft}
          onDraftChange={props.onDraftChange}
          onSave={props.onSave}
        />
      </div>
    </div>
  );
}
