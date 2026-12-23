import { useDroppable } from "@dnd-kit/core";
import type { ProviderInstanceId, ScopedThreadRef } from "@t3tools/contracts";
import { n, part, plural, T, useGT } from "gt-react";
import { ChevronRightIcon, CircleAlertIcon, Trash2Icon } from "lucide-react";
import type { CSSProperties, MouseEvent as ReactMouseEvent } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { shouldShowInstanceBadge } from "../../providerInstances";
import type { SidebarThreadSummary } from "../../types";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { sidebarNestId } from "../Sidebar.drag";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { SidebarProviderEntry } from "./SidebarThreadRow";
import { sidebarModelStack, type SidebarSubtreeFold } from "./subagentTree";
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

/** Where the icons of a stack sit in its 16px slot, front first, in px. */
const MODEL_STACK_BOXES = [
  [{ x: 1, y: 1, size: 14 }],
  [
    { x: -1, y: 4, size: 12 },
    { x: 7, y: 0, size: 10 },
  ],
  [
    { x: -1, y: 5, size: 11 },
    { x: 6, y: 6, size: 10 },
    { x: 4, y: -1, size: 10 },
  ],
] as const;

const rem = (px: number) => `${px / 16}rem`;

/**
 * The models of a thread before its title: its own, or a stack of them in the same slot, so every
 * title keeps its place. The slot stays when nothing is known about the provider.
 */
export function ForkSidebarModelStack(props: {
  readonly thread: SidebarThreadSummary;
  readonly memberInstanceIds: ReadonlyArray<ProviderInstanceId> | undefined;
  /** Hops while the thread works. */
  readonly isWorking: boolean;
  readonly providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry>;
}) {
  const entries = sidebarModelStack(props.thread, props.memberInstanceIds).flatMap(
    (instanceId) => props.providerEntryByInstanceId.get(instanceId) ?? [],
  );
  const boxes = MODEL_STACK_BOXES[entries.length - 1] ?? [];
  return (
    <span
      aria-hidden
      data-model-stack={entries.length}
      className="pointer-events-none relative inline-flex size-4 shrink-0"
    >
      {entries.map((entry, index) => {
        const box = boxes[index]!;
        // Every icon in front cuts its round outline out of this one, so logos never touch.
        const mask = boxes
          .slice(0, index)
          .map((front) => {
            const center = (axis: "x" | "y") => rem(front[axis] - box[axis] + front.size / 2);
            const radius = front.size / 2 + 1;
            return `radial-gradient(circle at ${center("x")} ${center("y")}, transparent ${rem(radius)}, black ${rem(radius + 0.5)})`;
          })
          .join(", ");
        return (
          <span
            key={entry.instanceId}
            style={
              {
                left: rem(box.x),
                top: rem(box.y),
                zIndex: boxes.length - index,
                ...(mask === "" ? {} : { maskImage: mask, maskComposite: "intersect" }),
                "--model-icon-size": rem(box.size),
              } as CSSProperties
            }
            className={cn(
              "absolute inline-flex",
              index === 0 && props.isWorking && "motion-safe:animate-provider-hop",
            )}
          >
            <ProviderInstanceIcon
              driverKind={entry.driverKind}
              displayName={entry.displayName}
              accentColor={entry.accentColor}
              acpRegistryAgentId={entry.acpRegistryAgentId}
              acpRegistryIconUrl={entry.acpRegistryIconUrl}
              showBadge={
                index === 0 &&
                shouldShowInstanceBadge(entry, props.providerEntryByInstanceId.values())
              }
              size="compact"
              iconClassName={cn(
                "size-(--model-icon-size)",
                props.isWorking ? "opacity-100" : "opacity-75",
              )}
            />
          </span>
        );
      })}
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
      {!isExpanded && summary.failedCount > 0 ? (
        <span className="me-1 inline-flex items-center gap-0.5 text-error-foreground">
          <CircleAlertIcon aria-hidden className="size-3 shrink-0" />
          {summary.failedCount}
        </span>
      ) : null}
      {isExpanded ? null : gt`${{ count: fold.foldableCount }} more`}
      <ChevronRightIcon
        aria-hidden
        className={cn("size-3 shrink-0 transition-transform", isExpanded && "rotate-90")}
      />
    </SharedTooltipTrigger>
  );
}
