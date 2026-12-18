import { useDroppable } from "@dnd-kit/core";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { n, part, plural, T, useGT } from "gt-react";
import { ChevronRightIcon, Trash2Icon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import type { SidebarThreadSummary } from "../../types";
import { sidebarNestId } from "../Sidebar.drag";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { SidebarSubtreeSummary } from "./subagentTree";
import { sidebarJoinId } from "./taskGroups.logic";

/**
 * Adds the covered-row drop targets to a row's drag bag: the left half groups the dragged
 * thread with this row, the right half nests it under this row.
 */
export function useForkCoveredRowBag<
  Bag extends { readonly setNodeRef: (node: HTMLElement | null) => void },
>(
  bag: Bag,
  input: {
    readonly sortableId: string;
    readonly thread: SidebarThreadSummary;
    readonly canOperateThread: boolean;
    readonly contextDrag: boolean;
  },
) {
  const disabled =
    !input.canOperateThread ||
    input.thread.archivedAt !== null ||
    input.thread.lineage.sideChat === true ||
    input.thread.lineage.workflowStep === true;
  const { setNodeRef: setNestNodeRef, isOver: nestOver } = useDroppable({
    id: sidebarNestId(input.sortableId),
    disabled,
  });
  const { setNodeRef: setJoinNodeRef, isOver: joinOver } = useDroppable({
    id: sidebarJoinId(input.sortableId),
    disabled,
  });
  const setNodeRef = useStableCallback((node: HTMLElement | null) => {
    bag.setNodeRef(node);
    setNestNodeRef(node);
    setJoinNodeRef(node);
  });
  return {
    ...bag,
    setNodeRef,
    nestOver: nestOver && !input.contextDrag,
    joinOver: joinOver && !input.contextDrag,
  };
}

/** The line a dragged thread lands on when it reorders inside a task group. */
export function ForkSidebarInsertLine(props: {
  readonly edge: "before" | "after" | null | undefined;
}) {
  if (props.edge == null) return null;
  return (
    <span
      aria-hidden
      data-testid="sidebar-insert-line"
      className={cn(
        "pointer-events-none absolute inset-x-1.5 z-20 h-0.5 rounded-full bg-primary",
        props.edge === "before" ? "top-0" : "bottom-0",
      )}
    />
  );
}

/** The row's quick delete, which deletes without the menu's confirmation. */
export function ForkSidebarQuickDeleteButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onDelete: ((threadRef: ScopedThreadRef) => void) | undefined;
  readonly className?: string;
  readonly iconClassName?: string;
}) {
  const gt = useGT();
  const handleClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    props.onDelete?.(props.threadRef);
  };
  return (
    <SharedTooltipTrigger
      side="top"
      render={
        <button
          type="button"
          aria-label={gt`Delete thread`}
          onClick={handleClick}
          className={
            props.className ??
            "inline-flex cursor-pointer items-center rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-destructive-foreground"
          }
        />
      }
      label={
        <>
          <T>Delete thread</T>
        </>
      }
    >
      <Trash2Icon className={props.iconClassName ?? "size-3"} />
    </SharedTooltipTrigger>
  );
}

/** Expands or collapses the subagents and nested threads under a row. */
export function ForkSidebarSubtreeToggle(props: {
  readonly subtree:
    | (SidebarSubtreeSummary & {
        readonly expanded: boolean;
        readonly onToggle: (threadKey: string, currentlyExpanded: boolean) => void;
      })
    | undefined;
  readonly threadKey: string;
  /** Folder rows have an empty gutter left of the title, so the chevron sits there like a tree's. */
  readonly inGutter: boolean;
}) {
  const gt = useGT();
  const { subtree } = props;
  if (subtree === undefined) return null;
  const subtreeLabel = gt`${plural(
    { count: subtree.totalCount },
    {
      one: part`${n} nested thread`,
      other: part`${n} nested threads`,
    },
  )}`;
  return (
    <button
      type="button"
      data-sidebar-tree-toggle
      data-testid="sidebar-subagent-tree-toggle"
      aria-expanded={subtree.expanded}
      aria-label={
        subtree.expanded
          ? gt`Collapse ${{ label: subtreeLabel }}`
          : gt`Expand ${{ label: subtreeLabel }}`
      }
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        subtree.onToggle(props.threadKey, subtree.expanded);
      }}
      className={cn(
        "inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-sidebar-muted-foreground transition-colors hover:bg-sidebar-control-surface hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        props.inGutter && "absolute start-4 top-2.5",
      )}
    >
      <ChevronRightIcon
        aria-hidden
        className={cn("size-3.5 transition-transform", subtree.expanded && "rotate-90")}
      />
    </button>
  );
}
