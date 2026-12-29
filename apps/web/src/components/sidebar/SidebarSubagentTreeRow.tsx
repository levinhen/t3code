import { useDraggable, useDroppable } from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { useEnvironmentScope } from "../../state/session";
import { sidebarNestId } from "../Sidebar.drag";
import { toServerClock } from "@t3tools/client-runtime/clock";
import {
  parseScopedThreadKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { formatWorkingDurationLabel } from "@t3tools/client-runtime/state/models";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import {
  BotIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  FolderGit2Icon,
  GitBranchIcon,
  MessagesSquareIcon,
} from "lucide-react";
import {
  memo,
  useEffect,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { useGT, useMessages } from "gt-react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useNowSecond } from "../../hooks/useNowSecond";
import { shouldShowInstanceBadge } from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useThreadShell } from "../../state/entities";
import { threadFamilies } from "../../state/threads";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import type { SidebarThreadSummary } from "../../types";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { formatWorktreePathForDisplay } from "../../worktreeCleanup";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { resolveWorkingStartedAt, type SidebarDropVerb } from "../Sidebar.logic";
import { ThreadHoverCard, ThreadHoverCardPopup } from "../ThreadHoverCard";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Tooltip, TooltipTrigger } from "../ui/tooltip";
import { ForkSidebarSubtreeToggle, SUB_MODEL_FACE_CLASS_NAME } from "./forkSidebarRowParts";
import {
  dropVerbBadge,
  resolveThreadStatusPresentation,
  TopStatusIcon,
  type SidebarProviderEntry,
} from "./SidebarThreadRow";
import { SUB_MODEL_FACE_REM, type SidebarSubtreeFold } from "./subagentTree";

function SubagentRelativeTime(props: { timestamp: string | null }) {
  const nowMinute = useNowMinute();
  const messages = useMessages();
  return props.timestamp === null
    ? null
    : formatCompactRelativeTime(props.timestamp, messages, Date.parse(`${nowMinute}:00.000Z`));
}

function SubagentWorkingDuration(props: {
  environmentId: EnvironmentId;
  startedAt: string | null;
}) {
  const startedMs = props.startedAt !== null ? Date.parse(props.startedAt) : Number.NaN;
  if (Number.isNaN(startedMs)) return null;
  return <SubagentWorkingDurationTick environmentId={props.environmentId} startedMs={startedMs} />;
}

function SubagentWorkingDurationTick(props: { environmentId: EnvironmentId; startedMs: number }) {
  const nowMs = useNowSecond();
  const messages = useMessages();
  return (
    <span className="tabular-nums">
      {formatWorkingDurationLabel(
        toServerClock(props.environmentId, nowMs) - props.startedMs,
        messages,
      )}
    </span>
  );
}

/** Holds a thread's family in the shell rows while its subtree is open, so idle children load. */
export function SidebarThreadFamilyMount({ threadKey }: { threadKey: string }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the family in the thread family registry while the subtree is open
  useEffect(() => {
    const ref = parseScopedThreadKey(threadKey);
    if (ref === null) return;
    return threadFamilies.mount(appAtomRegistry, ref.environmentId, ref.threadId);
  }, [threadKey]);
  return null;
}

const MAX_INDENTED_DEPTH = 3;
/** Horizontal step from one nested spine to the next. */
const LINE_STEP_REM = 1.25;

export interface SidebarSubagentTreeRowProps {
  readonly thread: SidebarThreadSummary;
  readonly parentKey: string;
  readonly depth: number;
  readonly fold: SidebarSubtreeFold;
  readonly openLines: number;
  readonly startsLine: boolean;
  /** Shown under a collapsed parent because it is running, waiting on the user, or open. */
  readonly peek?: boolean | undefined;
  /** Horizontal center of the parent row's leading icon, in rem. */
  readonly spineInsetRem: number;
  readonly isActive: boolean;
  readonly contextDrag?: boolean | undefined;
  readonly draggingOverNest?: boolean | undefined;
  readonly isAncestorDragging?: boolean | undefined;
  readonly dropVerb?: SidebarDropVerb | null | undefined;
  readonly revealRef?:
    | ((row: HTMLElement, threadKey: string) => (() => void) | undefined)
    | undefined;
  readonly providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry>;
  readonly onToggleExpand: (threadKey: string, currentlyExpanded: boolean) => void;
  readonly onThreadClick: (event: ReactMouseEvent, threadRef: ScopedThreadRef) => void;
  readonly onThreadActivate: (threadRef: ScopedThreadRef) => void;
  readonly onContextMenu: (
    threadRef: ScopedThreadRef,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}

export const SidebarSubagentTreeRow = memo(function SidebarSubagentTreeRow(
  props: SidebarSubagentTreeRowProps,
) {
  const gt = useGT();
  const threadRef = scopeThreadRef(props.thread.environmentId, props.thread.id);
  const threadKey = scopedThreadKey(threadRef);
  const thread = useThreadShell(threadRef) ?? props.thread;
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const disabled =
    !canOperate ||
    thread.archivedAt !== null ||
    thread.lineage.sideChat === true ||
    thread.lineage.workflowStep === true;
  const drag = useDraggable({ id: threadKey, disabled });
  const nest = useDroppable({ id: sidebarNestId(threadKey), disabled });
  const isDragging = drag.isDragging && props.contextDrag !== true;
  const isNestOver = nest.isOver && props.contextDrag !== true;
  const setDragRef = (node: HTMLElement | null) => {
    drag.setNodeRef(node);
    nest.setNodeRef(node);
  };
  const status = resolveThreadListStatus(thread);
  const isWorking = status === "working" || status === "preparing";
  const workingStartedAt = resolveWorkingStartedAt(thread);
  const isSideChat = thread.lineage.sideChat === true;

  const modelInstanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  const providerEntry = props.providerEntryByInstanceId.get(modelInstanceId) ?? null;
  const showInstanceBadge =
    providerEntry !== null &&
    shouldShowInstanceBadge(providerEntry, props.providerEntryByInstanceId.values());
  const selectedModel = providerEntry?.models.find(
    (model) => model.slug === thread.modelSelection.model,
  );
  const modelLabel = selectedModel
    ? getTriggerDisplayModelName(selectedModel, providerEntry?.driverKind)
    : thread.modelSelection.model;

  const statusPresentation = resolveThreadStatusPresentation(gt, {
    status,
    goal: thread.goal?.status === "active",
    woke: false,
    unread: false,
  });

  const depth = Math.min(props.depth, MAX_INDENTED_DEPTH);
  const isLastSibling = props.openLines >> (depth - 1) === 0;
  const { revealRef } = props;
  const rowRef = (row: HTMLElement | null) =>
    row === null ? undefined : revealRef?.(row, threadKey);

  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    props.onThreadActivate(threadRef);
  };

  const worktreePath = thread.worktreePath?.trim();
  // Lines of the levels above that run on past this row.
  const passingLevels = Array.from({ length: depth - 1 }, (_, level) => level).filter(
    (level) => (props.openLines >> level) & 1,
  );

  const dragDestination =
    isDragging && props.dropVerb ? (
      <span
        role="status"
        className="pointer-events-none ml-auto inline-flex h-5 shrink-0 items-center gap-1 rounded-sm border border-primary/40 bg-primary/10 px-1.5 text-2xs font-medium text-primary"
      >
        {dropVerbBadge[props.dropVerb]}
      </span>
    ) : null;

  return (
    <li
      ref={setDragRef}
      {...drag.listeners}
      data-subagent-tree-item={threadKey}
      data-subagent-depth={props.depth}
      data-subagent-peek={props.peek || undefined}
      style={{
        paddingInlineStart: `${props.spineInsetRem + (depth - 1) * LINE_STEP_REM - SUB_MODEL_FACE_REM / 2}rem`,
        ...(isDragging && drag.transform
          ? { transform: CSS.Translate.toString(drag.transform) }
          : undefined),
      }}
      className={cn(
        "relative list-none",
        isDragging && "z-20",
        props.isAncestorDragging && !isDragging && "pointer-events-none opacity-35",
      )}
    >
      {isNestOver && (
        <span className="pointer-events-none absolute right-2 top-1/2 z-20 -translate-y-1/2 rounded-sm bg-primary px-1.5 py-0.5 text-2xs font-medium text-primary-foreground shadow-xs">
          {gt`Nest here`}
        </span>
      )}
      {isDragging ? null : (
        // Split each stem around the circular face so translucent themes show no line behind it.
        <span
          aria-hidden
          style={{ insetInlineStart: `calc(${props.spineInsetRem}rem - 0.5px)` }}
          className="pointer-events-none absolute inset-y-0 text-sidebar-foreground opacity-20"
        >
          {passingLevels.map((level) => (
            <span
              key={level}
              style={{ insetInlineStart: `${level * LINE_STEP_REM}rem` }}
              className="absolute -top-px bottom-0 border-s border-current"
            />
          ))}
          <span
            style={{ insetInlineStart: `${(depth - 1) * LINE_STEP_REM}rem` }}
            className={cn(
              "absolute bottom-[calc(50%+0.5625rem)] border-s border-current",
              props.startsLine && props.depth <= MAX_INDENTED_DEPTH
                ? props.depth === 1
                  ? "-top-1.5"
                  : "-top-0.5"
                : "-top-px",
            )}
          />
          {isLastSibling ? null : (
            <span
              style={{ insetInlineStart: `${(depth - 1) * LINE_STEP_REM}rem` }}
              className="absolute top-[calc(50%+0.5625rem)] bottom-0 border-s border-current"
            />
          )}
        </span>
      )}
      <Tooltip disabled={isDragging}>
        <TooltipTrigger
          render={
            <div
              ref={rowRef}
              role="button"
              tabIndex={0}
              data-sidebar-row={threadKey}
              data-sidebar-parent={props.parentKey}
              data-testid="sidebar-subagent-row"
              aria-current={props.isActive ? "page" : undefined}
              className="group/subagent-row relative flex h-7 w-full cursor-pointer items-center gap-1 text-left text-xs outline-none [content-visibility:auto] [contain-intrinsic-size:auto_--spacing(7)] select-none"
              onClick={(event) => props.onThreadClick(event, threadRef)}
              onKeyDown={handleKeyDown}
              onContextMenu={(event) => {
                event.preventDefault();
                props.onContextMenu(
                  threadRef,
                  { x: event.clientX, y: event.clientY },
                  contextMenuSourceOf(event),
                );
              }}
            />
          }
        >
          <span
            className={cn(
              SUB_MODEL_FACE_CLASS_NAME,
              props.isActive && "bg-sidebar-foreground/10 ring-sidebar-foreground/25",
            )}
          >
            {providerEntry ? (
              <ProviderInstanceIcon
                driverKind={providerEntry.driverKind}
                displayName={providerEntry.displayName}
                accentColor={providerEntry.accentColor}
                acpRegistryAgentId={providerEntry.acpRegistryAgentId}
                acpRegistryIconUrl={providerEntry.acpRegistryIconUrl}
                showBadge={false}
                size="compact"
                iconClassName={cn(
                  "size-3",
                  !isWorking &&
                    !props.isActive &&
                    "opacity-75 group-hover/subagent-row:opacity-100",
                )}
              />
            ) : isSideChat ? (
              <MessagesSquareIcon aria-hidden className="size-3 text-muted-foreground" />
            ) : (
              <BotIcon aria-hidden className="size-3 text-muted-foreground" />
            )}
          </span>
          <span
            className={cn(
              "flex h-6.5 min-w-0 flex-1 items-center gap-1.5 rounded-md ps-1.5 pe-2.5 group-focus-visible/subagent-row:ring-2 group-focus-visible/subagent-row:ring-inset group-focus-visible/subagent-row:ring-ring",
              isNestOver && "bg-primary/10 ring-1 ring-inset ring-primary/70",
              isDragging
                ? props.draggingOverNest
                  ? "bg-sidebar-row-active/90 text-sidebar-foreground opacity-80 shadow-md ring-1 ring-inset ring-sidebar-border/70"
                  : "bg-sidebar-row-active text-sidebar-foreground shadow-md ring-1 ring-inset ring-sidebar-border/70"
                : props.isActive
                  ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
                  : "text-sidebar-muted-foreground group-hover/subagent-row:bg-sidebar-row-hover group-hover/subagent-row:text-sidebar-foreground",
            )}
          >
            <span
              dir={textDirection(thread.title)}
              className={cn(
                "min-w-0 flex-1 truncate",
                props.isActive ? "font-medium text-sidebar-foreground" : "font-normal",
              )}
            >
              {thread.title}
            </span>
            <ForkSidebarSubtreeToggle
              fold={props.fold}
              onToggle={props.onToggleExpand}
              threadKey={threadKey}
            />
            {dragDestination ?? (
              <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-2xs text-secondary-label tabular-nums [&_svg]:size-3">
                {statusPresentation ? (
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 font-medium",
                      statusPresentation.className,
                    )}
                  >
                    <TopStatusIcon icon={statusPresentation.icon} />
                    {isWorking && workingStartedAt !== null ? (
                      <>
                        <span className="sr-only">{statusPresentation.label}</span>
                        <SubagentWorkingDuration
                          environmentId={thread.environmentId}
                          startedAt={workingStartedAt}
                        />
                      </>
                    ) : (
                      statusPresentation.label
                    )}
                  </span>
                ) : (
                  <>
                    {thread.latestRun?.status === "completed" ? (
                      <CircleCheckIcon aria-hidden className="text-success-foreground/75" />
                    ) : null}
                    <SubagentRelativeTime timestamp={resolveThreadActivityTimestamp(thread)} />
                  </>
                )}
              </span>
            )}
          </span>
        </TooltipTrigger>
        <ThreadHoverCardPopup side="right" align="start" sideOffset={4}>
          <ThreadHoverCard title={thread.title}>
            {providerEntry ? (
              <div className="flex min-w-0 items-center gap-2">
                <ProviderInstanceIcon
                  driverKind={providerEntry.driverKind}
                  displayName={providerEntry.displayName}
                  accentColor={providerEntry.accentColor}
                  acpRegistryAgentId={providerEntry.acpRegistryAgentId}
                  acpRegistryIconUrl={providerEntry.acpRegistryIconUrl}
                  showBadge={showInstanceBadge && providerEntry.accentColor !== undefined}
                  badgeContent="none"
                  badgeClassName="h-2 min-w-2 px-0"
                  iconClassName="size-3 shrink-0 opacity-60"
                />
                <div className="min-w-0 truncate text-foreground/75">
                  {showInstanceBadge ? `${modelLabel} · ${providerEntry.displayName}` : modelLabel}
                </div>
              </div>
            ) : null}
            {thread.branch ? (
              <div className="flex min-w-0 items-center gap-2">
                <GitBranchIcon className="size-3 shrink-0 stroke-muted-foreground" />
                <MiddleTruncate value={thread.branch} className="flex" />
              </div>
            ) : null}
            {worktreePath ? (
              <div className="flex min-w-0 items-center gap-2">
                <FolderGit2Icon className="size-3 shrink-0 stroke-muted-foreground" />
                <MiddleTruncate
                  value={formatWorktreePathForDisplay(worktreePath)}
                  className="flex"
                />
              </div>
            ) : null}
            {thread.runtime?.lastError ? (
              <div className="flex min-w-0 items-center gap-2 text-error">
                <CircleAlertIcon className="size-3 shrink-0 stroke-current" />
                <div className="min-w-0 truncate">{thread.runtime.lastError}</div>
              </div>
            ) : null}
          </ThreadHoverCard>
        </ThreadHoverCardPopup>
      </Tooltip>
    </li>
  );
});
