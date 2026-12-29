import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { MegaphoneIcon } from "lucide-react";

import { useTaskGroups } from "../../state/taskGroups";
import { type CommandPaletteActionItem, ITEM_ICON_CLASS } from "../CommandPalette.logic";
import { useOpenNoticeBoard } from "./useOpenNoticeBoard";

/** Opens any task group's notice board from the palette. */
export function useNoticeBoardPaletteItems(input: {
  readonly defaultProjectRef: ScopedProjectRef | null;
}): ReadonlyArray<CommandPaletteActionItem> {
  const gt = useGT();
  const groups = useTaskGroups();
  const openNoticeBoard = useOpenNoticeBoard();
  return groups
    .filter((group) => group.archivedAt === null)
    .map((group) => ({
      kind: "action",
      value: `action:notice-board:${group.environmentId}:${group.id}`,
      searchTerms: ["notice", "shared folder", "room", "group chat", group.title],
      title: gt`Open notice board: ${{ title: group.title }}`,
      icon: <MegaphoneIcon className={ITEM_ICON_CLASS} />,
      run: () => openNoticeBoard(group, input.defaultProjectRef),
    }));
}
