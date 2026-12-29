import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { MegaphoneIcon } from "lucide-react";

import { closeRightPanel } from "~/lib/closeRightPanel";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";
import { useThreadTaskGroup } from "./useThreadTaskGroup";

/** The title bar's way to the task group's notice board; nothing for a thread in no group. */
export function NoticeBoardButton(props: { readonly threadRef: ScopedThreadRef }) {
  const { threadRef } = props;
  const gt = useGT();
  const group = useThreadTaskGroup(threadRef);
  const shown = useRightPanelStore((store) => {
    const panel = selectThreadRightPanelState(store.byThreadKey, threadRef);
    return panel.isOpen && panel.activeSurfaceId === "notice-board";
  });
  if (!group) return null;
  const unread = group.room?.status === "open" && group.room.unread === true;
  return (
    <SharedTooltipTrigger
      label={gt`Notice board and shared folder`}
      side="bottom"
      render={
        <Toggle
          size="sm"
          variant="ghost"
          pressed={shown}
          aria-label={unread ? gt`Notice board, new` : gt`Notice board`}
          className="shrink-0 [-webkit-app-region:no-drag]"
          onPressedChange={(pressed) => {
            if (pressed) useRightPanelStore.getState().open(threadRef, "notice-board");
            else closeRightPanel(threadRef, null);
          }}
        />
      }
    >
      <MegaphoneIcon className="size-4" />
      {unread ? (
        <span aria-hidden className="absolute end-1 top-1 size-1.5 rounded-full bg-success" />
      ) : null}
    </SharedTooltipTrigger>
  );
}
