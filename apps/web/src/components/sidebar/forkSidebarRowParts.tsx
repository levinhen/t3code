import { useDroppable } from "@dnd-kit/core";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { n, part, plural, T, useGT } from "gt-react";
import { ChevronRightIcon, CircleAlertIcon, Trash2Icon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { shouldShowInstanceBadge } from "../../providerInstances";
import type { SidebarThreadSummary } from "../../types";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { sidebarNestId } from "../Sidebar.drag";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { SidebarProviderEntry } from "./SidebarThreadRow";
import {
  MODEL_FACE_REM,
  MODEL_STACK_STEP_REM,
  sidebarModelStack,
  sidebarModelStackWidthRem,
  type SidebarSubtreeFold,
} from "./subagentTree";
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

/** The round face a model's 1.125rem logo sits on; an account's tab hangs out of its right side. */
export const MODEL_FACE_CLASS_NAME =
  "flex size-6 shrink-0 items-center rounded-full bg-sidebar-foreground/6 ps-0.75 ring-1 ring-inset ring-sidebar-foreground/15";
export const SUB_MODEL_FACE_CLASS_NAME =
  "flex size-4.5 shrink-0 items-center justify-center rounded-full bg-sidebar-foreground/6 ring-1 ring-inset ring-sidebar-foreground/15";
// Faces are see-through, so the next one cuts its outline out of the one it covers.
const COVERED_FACE_MASK = `radial-gradient(circle at ${MODEL_STACK_STEP_REM + MODEL_FACE_REM / 2}rem 50%, transparent ${MODEL_FACE_REM / 2 + 0.0625}rem, black ${MODEL_FACE_REM / 2 + 0.09375}rem)`;

/**
 * The models of a thread before its title, on one line from left to right: its own, then the
 * others, each covering part of the one before.
 */
export function ForkSidebarModelStack(props: {
  readonly thread: SidebarThreadSummary;
  readonly memberInstanceIds: ReadonlyArray<ProviderInstanceId> | undefined;
  readonly isWorking: boolean;
  readonly providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry>;
}) {
  const entries = sidebarModelStack(
    props.thread,
    props.providerEntryByInstanceId,
    props.memberInstanceIds,
  );
  return (
    <span
      aria-hidden
      data-model-stack={entries.length}
      className="pointer-events-none relative isolate inline-flex h-4 shrink-0"
      style={{ width: `${sidebarModelStackWidthRem(entries.length)}rem` }}
    >
      {entries.map((entry, index) => (
        <span
          key={entry.instanceId}
          className={cn("absolute -top-1", MODEL_FACE_CLASS_NAME)}
          style={{
            left: `${index * MODEL_STACK_STEP_REM}rem`,
            ...(index < entries.length - 1 ? { maskImage: COVERED_FACE_MASK } : {}),
          }}
        >
          <ProviderInstanceIcon
            driverKind={entry.driverKind}
            displayName={entry.displayName}
            accentColor={entry.accentColor}
            acpRegistryAgentId={entry.acpRegistryAgentId}
            acpRegistryIconUrl={entry.acpRegistryIconUrl}
            // In a stack the next face covers the place of an account's tab.
            showBadge={
              entries.length === 1 &&
              shouldShowInstanceBadge(entry, props.providerEntryByInstanceId.values())
            }
            size="compact"
            iconClassName={cn("size-4.5", !props.isWorking && "opacity-75")}
          />
        </span>
      ))}
    </span>
  );
}

/**
 * Shows how many nested threads a collapsed row hides, and folds them away again. Running and
 * waiting ones show under the row by themselves, so a row that hides nothing has no button.
 */
export function ForkSidebarSubtreeToggle(props: {
  readonly fold: SidebarSubtreeFold | undefined;
  readonly onToggle: (threadKey: string, currentlyExpanded: boolean) => void;
  readonly threadKey: string;
}) {
  const gt = useGT();
  const { fold } = props;
  if (fold === undefined || fold.foldableCount <= 0) return null;
  const { summary, isExpanded } = fold;
  const hasHiddenFailures = !isExpanded && summary.failedCount > 0;
  const totalLabel = gt`${plural(
    { count: summary.totalCount },
    {
      one: part`${n} nested thread`,
      other: part`${n} nested threads`,
    },
  )}`;
  const label = [
    totalLabel,
    summary.attentionCount > 0 && gt`${{ count: summary.attentionCount }} waiting on you`,
    summary.runningCount > 0 && gt`${{ count: summary.runningCount }} running`,
    summary.failedCount > 0 && gt`${{ count: summary.failedCount }} failed`,
    summary.doneCount > 0 && gt`${{ count: summary.doneCount }} done`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <SharedTooltipTrigger
      side="top"
      label={label}
      render={
        <button
          type="button"
          data-sidebar-tree-toggle
          data-testid="sidebar-subagent-tree-toggle"
          aria-expanded={isExpanded}
          aria-label={
            isExpanded ? gt`Collapse ${{ label: totalLabel }}` : gt`Expand ${{ label: totalLabel }}`
          }
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            props.onToggle(props.threadKey, isExpanded);
          }}
          className="inline-flex h-5 shrink-0 cursor-pointer items-center gap-0.5 rounded-sm -mx-1 px-1 text-2xs text-secondary-label tabular-nums outline-none transition-colors hover:bg-sidebar-control-surface hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
    >
      {hasHiddenFailures ? (
        <span className="me-1 inline-flex items-center gap-0.5 text-error-foreground @max-[18rem]/tree-row:hidden">
          <CircleAlertIcon aria-hidden className="size-3 shrink-0" />
          {summary.failedCount}
        </span>
      ) : null}
      {isExpanded ? null : (
        <span
          data-count={fold.foldableCount}
          className="@max-[14rem]/tree-row:hidden @max-[18rem]/tree-row:before:content-[attr(data-count)]"
        >
          <span className="@max-[18rem]/tree-row:hidden">{gt`${{ count: fold.foldableCount }} more`}</span>
        </span>
      )}
      <ChevronRightIcon
        aria-hidden
        className={cn(
          "size-3 shrink-0 transition-transform",
          hasHiddenFailures && "@max-[18rem]/tree-row:text-error-foreground",
          isExpanded && "rotate-90",
        )}
      />
    </SharedTooltipTrigger>
  );
}
