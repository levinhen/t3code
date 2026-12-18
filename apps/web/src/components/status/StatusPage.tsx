import { useAtomValue } from "@effect/atom-react";
import {
  buildStatusBoard,
  statusCardCount,
  type StatusColumn,
  type StatusSubGroupCard,
} from "@t3tools/client-runtime/state/status-board";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import {
  AuthOrchestrationOperateScope,
  type ContextMenuSource,
  type NextStepOffer,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronRightIcon,
  CornerDownRightIcon,
  EllipsisIcon,
  LightbulbIcon,
  ListPlusIcon,
  ListTreeIcon,
  SquareIcon,
} from "lucide-react";
import {
  memo,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { isElectron } from "../../env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadActionMenu } from "../../hooks/useThreadActionMenu";
import { useThreadActions } from "../../hooks/useThreadActions";
import type { MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useBacklogItems, useNextStepOffers } from "../../state/backlog";
import {
  useDelegatedUnderParent,
  useHiddenThreadKeys,
  useIdleSubagents,
  useProjects,
  useQuietThreadShells,
} from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentScopeDenied } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import type { SidebarThreadSummary } from "../../types";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { resolveThreadStatusPill, type ThreadStatusPill } from "../Sidebar.logic";
import { sidebarProviderEntriesAtom } from "../Sidebar";
import { SidebarThreadFamilyMount } from "../sidebar/SidebarSubagentTreeRow";
import type { SidebarProviderEntry } from "../sidebar/SidebarThreadRow";
import { SidebarInset } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { StatusBacklogColumn, useBacklogActions } from "./StatusBacklog";
import { CardAction, CardToolbar } from "./statusCardParts";

type ProviderEntries = ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>;

interface MenuRequest {
  readonly id: number;
  readonly threadRef: ScopedThreadRef;
  readonly projectCwd: string | null;
  readonly position: { readonly x: number; readonly y: number };
  readonly source: ContextMenuSource | undefined;
}

interface CardHandlers {
  readonly onOpen: (threadRef: ScopedThreadRef) => void;
  readonly onMenu: (thread: SidebarThreadSummary, event: ReactMouseEvent<HTMLElement>) => void;
  readonly onSettle: (threadRef: ScopedThreadRef) => void;
  readonly onStop: (threads: ReadonlyArray<SidebarThreadSummary>) => void;
  readonly onContinue: (thread: SidebarThreadSummary, step: NextStepOffer) => void;
  readonly onPutOff: (thread: SidebarThreadSummary, step: NextStepOffer) => void;
}

const COLUMN_DOT: Record<StatusColumn, string> = {
  attention: "bg-warning",
  working: "bg-info",
  done: "bg-success",
  continue: "bg-primary",
  idle: "bg-muted-foreground/45",
};

const refOf = (thread: Pick<SidebarThreadSummary, "environmentId" | "id">) =>
  scopeThreadRef(thread.environmentId, thread.id);

const providerEntryOf = (entries: ProviderEntries, thread: SidebarThreadSummary) =>
  entries
    .get(thread.environmentId)
    ?.get(thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId) ?? null;

/** A turn the Stop button can interrupt. */
const isStoppable = (thread: SidebarThreadSummary) =>
  thread.runtime !== null &&
  ["queued", "starting", "preparing", "running", "waiting"].includes(thread.runtime.status);

/** Opens the thread action menu for one request; keyed by request so each one mounts anew. */
function StatusThreadMenu({ request }: { readonly request: MenuRequest }) {
  const { openMenu } = useThreadActionMenu({
    threadRef: request.threadRef,
    projectCwd: request.projectCwd,
    canShareWithGuest: false,
  });
  // StrictMode replays the effect on the same fiber, so this keeps it to one menu.
  const shownId = useRef<number | null>(null);
  const show = useEffectEvent(() => {
    if (shownId.current === request.id) return;
    shownId.current = request.id;
    openMenu(request.position, request.source);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shows the native context menu once the request's menu hook has mounted
  useEffect(() => show(), []);
  return null;
}

export function StatusPage(props: {
  /** Opens the To start add form, under this scoped project key when it is one. */
  readonly addRequest: string | null;
  readonly onAddRequestDone: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const threads = useQuietThreadShells();
  const nextSteps = useNextStepOffers();
  const backlogItems = useBacklogItems();
  const backlog = useBacklogActions();
  const recordNextStep = useAtomCommand(orchestrationEnvironment.v2.recordNextStepActivity, {
    reportFailure: false,
    reportDefect: false,
  });
  const delegatedUnderParent = useDelegatedUnderParent();
  const idleSubagents = useIdleSubagents();
  const hiddenThreadKeys = useHiddenThreadKeys();
  const projects = useProjects();
  const providerEntries = useAtomValue(sidebarProviderEntriesAtom);
  const nowMinute = useNowMinute();
  const { settleThread } = useThreadActions();
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: true,
  });
  // Open groups, each with the parent whose finished subs it loads (null: none to load). That is
  // fixed when it opens, and the loads mount here rather than in the card: a loaded family can turn
  // the card into a plain thread card, and unmounting the load with it would loop.
  const [expanded, setExpanded] = useState<ReadonlyMap<string, string | null>>(() => new Map());
  const [menuRequest, setMenuRequest] = useState<MenuRequest | null>(null);
  const onOpen = useStableCallback((threadRef: ScopedThreadRef) => {
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });
  });
  const onMenu = useStableCallback(
    (thread: SidebarThreadSummary, event: ReactMouseEvent<HTMLElement>) => {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      const project = projects.find(
        (each) => each.environmentId === thread.environmentId && each.id === thread.projectId,
      );
      const request = {
        threadRef: refOf(thread),
        projectCwd: project?.workspaceRoot ?? null,
        // A button opens it under itself; a right click at the pointer.
        position:
          event.type === "click"
            ? { x: rect.left, y: rect.bottom + 4 }
            : { x: event.clientX, y: event.clientY },
        source: contextMenuSourceOf(event),
      };
      setMenuRequest((previous) => ({ ...request, id: (previous?.id ?? 0) + 1 }));
    },
  );
  const onSettle = useStableCallback(async (threadRef: ScopedThreadRef) => {
    const result = await settleThread(threadRef);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Failed to settle thread`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
      }),
    );
  });
  const onStop = useStableCallback((stopping: ReadonlyArray<SidebarThreadSummary>) => {
    for (const thread of stopping) {
      void interruptTurn({ environmentId: thread.environmentId, input: { threadId: thread.id } });
    }
  });
  // Puts the step in the thread's composer, unless the user already wrote something there.
  const onContinue = useStableCallback((thread: SidebarThreadSummary, step: NextStepOffer) => {
    const threadRef = refOf(thread);
    const store = useComposerDraftStore.getState();
    if ((store.getComposerDraft(threadRef)?.prompt ?? "").trim().length === 0) {
      store.setPrompt(threadRef, step.prompt);
    }
    onOpen(threadRef);
  });
  const onPutOff = useStableCallback(async (thread: SidebarThreadSummary, step: NextStepOffer) => {
    const saved = await backlog.add(thread.environmentId, {
      text: step.prompt,
      projectId: thread.projectId,
      taskGroupId: thread.taskGroupId ?? null,
      sourceThreadId: thread.id,
    });
    if (!saved) return;
    void recordNextStep({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, runId: step.runId, activity: "later", step: 0 },
    });
  });
  const toggle = useStableCallback((card: StatusSubGroupCard) =>
    setExpanded((previous) => {
      const next = new Map(previous);
      if (!next.delete(card.key)) {
        next.set(card.key, card.unloadedCount > 0 ? card.parentKey : null);
      }
      return next;
    }),
  );

  const handlers: CardHandlers = { onOpen, onMenu, onSettle, onStop, onContinue, onPutOff };
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const board = buildStatusBoard({
    threads,
    delegatedUnderParent,
    idleSubagents,
    hiddenThreadKeys,
    nextSteps,
    now: `${nowMinute}:00.000Z`,
  });
  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );
  const projectTitleOf = (thread: SidebarThreadSummary) =>
    projectByKey.get(`${thread.environmentId}:${thread.projectId}`)?.title ?? null;

  const columnTitle: Record<StatusColumn, string> = {
    attention: gt({ context: "status board column: threads waiting on the user" })`Needs you`,
    working: gt({ context: "status board column: threads at work" })`In progress`,
    done: gt({ context: "status board column: finished threads not yet read" })`Just finished`,
    continue: gt({
      context:
        "status board column: threads whose agent offered a next step the user has not taken",
    })`To continue`,
    idle: gt({
      context: "status board column: threads with nothing left to do, ready to settle",
    })`Ready to settle`,
  };
  // New items go under the project the user worked in last.
  const latestThread = threads.reduce<SidebarThreadSummary | null>(
    (latest, thread) =>
      latest === null ||
      (resolveThreadActivityTimestamp(thread) ?? "") >
        (resolveThreadActivityTimestamp(latest) ?? "")
        ? thread
        : latest,
    null,
  );
  const defaultProjectKey =
    latestThread === null
      ? null
      : scopedProjectKey(scopeProjectRef(latestThread.environmentId, latestThread.projectId));

  const renderColumn = (column: StatusColumn, className?: string) => {
    const cards = board[column];
    const count = cards.reduce((total, card) => total + statusCardCount(card), 0);
    return (
      <section
        key={column}
        data-status-column={column}
        aria-label={columnTitle[column]}
        className={cn("flex min-w-0 flex-col gap-2 xl:min-h-0", className)}
      >
        <header className="flex h-5 items-center gap-2 px-1 text-xs font-medium text-muted-foreground">
          <span aria-hidden className={cn("size-2 rounded-full", COLUMN_DOT[column])} />
          <span className="text-foreground">{columnTitle[column]}</span>
          <span className="tabular-nums">{count}</span>
        </header>
        <div className="flex min-h-0 flex-col gap-2 xl:overflow-y-auto">
          {cards.length === 0 ? (
            <p className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
              <T context="empty status board column">Nothing here</T>
            </p>
          ) : (
            cards.map((card) =>
              card.kind === "thread" ? (
                <StatusThreadCardView
                  key={card.key}
                  column={column}
                  thread={card.thread}
                  parent={card.parent}
                  nextStep={card.nextStep}
                  providerEntry={providerEntryOf(providerEntries, card.thread)}
                  projectTitle={projectTitleOf(card.thread)}
                  nowMs={nowMs}
                  handlers={handlers}
                />
              ) : (
                <StatusSubGroupCardView
                  key={card.key}
                  column={column}
                  card={card}
                  expanded={expanded.has(card.key)}
                  onToggle={toggle}
                  providerEntries={providerEntries}
                  projectTitle={card.parent === null ? null : projectTitleOf(card.parent)}
                  nowMs={nowMs}
                  handlers={handlers}
                />
              ),
            )
          )}
        </div>
      </section>
    );
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("status", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <h1 className="truncate text-sm font-medium">
            <T context="page that lists threads by what they are doing">Status</T>
          </h1>
        </WorkspacePageHeader>
        <div className="min-h-0 flex-1 overflow-y-auto xl:overflow-hidden">
          <div className="grid gap-4 p-4 md:grid-cols-2 xl:h-full xl:grid-cols-5">
            {renderColumn("attention")}
            {renderColumn("working")}
            {renderColumn("done")}
            {/* Both hold threads with nothing running, so they share a column. */}
            <div className="flex min-w-0 flex-col gap-4 xl:min-h-0">
              {renderColumn("continue", "xl:max-h-1/2 xl:shrink-0")}
              {renderColumn("idle", "xl:flex-1")}
            </div>
            <StatusBacklogColumn
              items={backlogItems}
              projects={projects}
              defaultProjectKey={defaultProjectKey}
              addRequest={props.addRequest}
              onAddRequestDone={props.onAddRequestDone}
              nowMs={nowMs}
            />
          </div>
        </div>
      </div>
      {[...new Set(expanded.values())].map((parentKey) =>
        parentKey === null ? null : (
          <SidebarThreadFamilyMount key={parentKey} threadKey={parentKey} />
        ),
      )}
      {menuRequest === null ? null : (
        <StatusThreadMenu key={menuRequest.id} request={menuRequest} />
      )}
    </SidebarInset>
  );
}

function StatusPillText(props: {
  readonly pill: ThreadStatusPill | null;
  /** Shows only the dot, leaving the label to screen readers, so narrow rows keep their titles. */
  readonly dotOnly?: boolean;
}) {
  const messages = useMessages();
  if (props.pill === null) return null;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1", props.pill.colorClass)}>
      <span aria-hidden className={cn("size-1.5 rounded-full", props.pill.dotClass)} />
      <span className={props.dotOnly ? "sr-only" : undefined}>{messages(props.pill.label)}</span>
    </span>
  );
}

function ThreadProviderIcon(props: { readonly entry: SidebarProviderEntry | null }) {
  if (props.entry === null) return null;
  return (
    <ProviderInstanceIcon
      driverKind={props.entry.driverKind}
      displayName={props.entry.displayName}
      accentColor={props.entry.accentColor}
      acpRegistryAgentId={props.entry.acpRegistryAgentId}
      acpRegistryIconUrl={props.entry.acpRegistryIconUrl}
      showBadge={false}
      size="compact"
      iconClassName="size-3.5"
    />
  );
}

function relativeTime(
  thread: SidebarThreadSummary | null,
  nowMs: number,
  resolve: MessageResolver,
) {
  const timestamp = thread === null ? null : resolveThreadActivityTimestamp(thread);
  return timestamp === null ? "" : formatRelativeTimeLabel(timestamp, nowMs, resolve);
}

const StatusThreadCardView = memo(function StatusThreadCardView(props: {
  readonly column: StatusColumn;
  readonly thread: SidebarThreadSummary;
  readonly parent: SidebarThreadSummary | null;
  readonly nextStep: NextStepOffer | null;
  readonly providerEntry: SidebarProviderEntry | null;
  readonly projectTitle: string | null;
  readonly nowMs: number;
  readonly handlers: CardHandlers;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { thread, parent, nextStep, handlers } = props;
  const denied = useEnvironmentScopeDenied(thread.environmentId, AuthOrchestrationOperateScope);
  const threadRef = refOf(thread);
  const canSettle =
    !denied &&
    parent === null &&
    thread.settledOverride !== "settled" &&
    props.column !== "working";
  const canStop = !denied && props.column === "working" && isStoppable(thread);
  const time = relativeTime(thread, props.nowMs, messages);
  return (
    <div
      data-status-card="thread"
      onContextMenu={(event) => handlers.onMenu(thread, event)}
      className="group/card relative rounded-lg border bg-card text-card-foreground shadow-xs/5 transition-colors hover:bg-accent/40"
    >
      <button
        type="button"
        aria-label={thread.title}
        onClick={() => handlers.onOpen(threadRef)}
        className="absolute inset-0 cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      />
      <div className="pointer-events-none relative flex min-w-0 flex-col gap-1 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <ThreadProviderIcon entry={props.providerEntry} />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{thread.title}</span>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{time}</span>
        </div>
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <StatusPillText pill={resolveThreadStatusPill({ thread })} />
          {parent === null ? (
            props.projectTitle === null ? null : (
              <span className="min-w-0 truncate">{props.projectTitle}</span>
            )
          ) : (
            <span className="inline-flex min-w-0 items-center gap-1">
              <CornerDownRightIcon aria-hidden className="size-3 shrink-0" />
              <span className="truncate">{parent.title}</span>
            </span>
          )}
        </div>
        {nextStep === null ? null : (
          <div className="flex min-w-0 items-start gap-1.5 text-xs text-foreground/80">
            <LightbulbIcon aria-hidden className="mt-px size-3.5 shrink-0 text-icon-muted" />
            <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{nextStep.prompt}</span>
            {nextStep.stepCount > 1 ? (
              <span className="shrink-0 tabular-nums text-muted-foreground">
                +{nextStep.stepCount - 1}
              </span>
            ) : null}
          </div>
        )}
      </div>
      <CardToolbar>
        {nextStep !== null && !denied ? (
          <>
            <CardAction
              label={gt`Continue with the next step`}
              onClick={() => handlers.onContinue(thread, nextStep)}
            >
              <CornerDownRightIcon />
            </CardAction>
            <CardAction
              label={gt`Save the next step to To start`}
              onClick={() => handlers.onPutOff(thread, nextStep)}
            >
              <ListPlusIcon />
            </CardAction>
          </>
        ) : null}
        {canStop ? (
          <CardAction label={gt`Stop`} onClick={() => handlers.onStop([thread])}>
            <SquareIcon />
          </CardAction>
        ) : null}
        {canSettle ? (
          <CardAction label={gt`Settle thread`} onClick={() => handlers.onSettle(threadRef)}>
            <CheckIcon />
          </CardAction>
        ) : null}
        <CardAction label={gt`Thread actions`} onClick={(event) => handlers.onMenu(thread, event)}>
          <EllipsisIcon />
        </CardAction>
      </CardToolbar>
    </div>
  );
});

const StatusSubGroupCardView = memo(function StatusSubGroupCardView(props: {
  readonly column: StatusColumn;
  readonly card: StatusSubGroupCard;
  readonly expanded: boolean;
  readonly onToggle: (card: StatusSubGroupCard) => void;
  readonly providerEntries: ProviderEntries;
  readonly projectTitle: string | null;
  readonly nowMs: number;
  readonly handlers: CardHandlers;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { card, handlers } = props;
  const denied = useEnvironmentScopeDenied(
    card.parent?.environmentId ?? card.threads[0]?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const count = statusCardCount(card);
  const parent = card.parent;
  const parentTitle = parent?.title ?? gt`Unknown thread`;
  const stoppable = denied ? [] : card.threads.filter(isStoppable);
  const providers = [
    ...new Map(
      card.threads.flatMap((thread) => {
        const entry = providerEntryOf(props.providerEntries, thread);
        return entry === null ? [] : [[entry.instanceId, entry] as const];
      }),
    ).values(),
  ].slice(0, 4);
  const latest = card.threads[0] ?? null;
  const subsLabel = gt`${plural(
    { count },
    { one: part`${{ count }} sub`, other: part`${{ count }} subs` },
  )}`;
  return (
    <div
      data-status-card="subs"
      className="overflow-hidden rounded-lg border bg-card text-card-foreground shadow-xs/5"
    >
      <div className="group/card relative transition-colors hover:bg-accent/40">
        <button
          type="button"
          aria-expanded={props.expanded}
          aria-label={gt`${{ title: parentTitle }}, ${plural(
            { count },
            { one: part`${{ count }} sub`, other: part`${{ count }} subs` },
          )}`}
          onClick={() => props.onToggle(card)}
          onContextMenu={parent === null ? undefined : (event) => handlers.onMenu(parent, event)}
          className="absolute inset-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
        <div className="pointer-events-none relative flex min-w-0 flex-col gap-1 px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform",
                props.expanded && "rotate-90",
              )}
            />
            <ListTreeIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{parentTitle}</span>
            <span className="shrink-0 rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">
              {subsLabel}
            </span>
          </div>
          {props.expanded ? null : (
            <div className="flex min-w-0 items-center gap-2 pl-5.5 text-xs text-muted-foreground">
              {providers.length === 0 ? null : (
                <span className="flex shrink-0 items-center gap-0.5">
                  {providers.map((entry) => (
                    <ThreadProviderIcon key={entry.instanceId} entry={entry} />
                  ))}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate">
                {card.threads.length > 0
                  ? card.threads.map((thread) => thread.title).join(" · ")
                  : props.projectTitle}
              </span>
              {card.unloadedFailedCount > 0 ? (
                <span className="shrink-0 text-error-foreground">
                  {gt`${{ count: card.unloadedFailedCount }} failed`}
                </span>
              ) : null}
              <span className="shrink-0 tabular-nums">
                {relativeTime(latest ?? parent, props.nowMs, messages)}
              </span>
            </div>
          )}
        </div>
        {parent === null && stoppable.length === 0 ? null : (
          <CardToolbar>
            {props.column === "working" && stoppable.length > 0 ? (
              <CardAction
                label={gt`${plural(
                  { count: stoppable.length },
                  {
                    one: part`Stop ${{ count: stoppable.length }} sub`,
                    other: part`Stop ${{ count: stoppable.length }} subs`,
                  },
                )}`}
                onClick={() => handlers.onStop(stoppable)}
              >
                <SquareIcon />
              </CardAction>
            ) : null}
            {parent === null ? null : (
              <CardAction
                label={gt`Open parent thread`}
                onClick={() => handlers.onOpen(refOf(parent))}
              >
                <ArrowUpRightIcon />
              </CardAction>
            )}
          </CardToolbar>
        )}
      </div>
      {props.expanded ? (
        <ul className="border-t py-1">
          {card.threads.map((thread) => (
            <StatusSubRow
              key={`${thread.environmentId}:${thread.id}`}
              column={props.column}
              thread={thread}
              providerEntry={providerEntryOf(props.providerEntries, thread)}
              canStop={!denied}
              nowMs={props.nowMs}
              handlers={handlers}
            />
          ))}
          {card.unloadedCount > 0 ? (
            <li className="px-3 py-1.5 pl-8.5 text-xs text-muted-foreground">
              {gt`${plural(
                { count: card.unloadedCount },
                {
                  one: part`Loading ${{ count: card.unloadedCount }} finished sub…`,
                  other: part`Loading ${{ count: card.unloadedCount }} finished subs…`,
                },
              )}`}
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
});

function StatusSubRow(props: {
  readonly column: StatusColumn;
  readonly thread: SidebarThreadSummary;
  readonly providerEntry: SidebarProviderEntry | null;
  readonly canStop: boolean;
  readonly nowMs: number;
  readonly handlers: CardHandlers;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { thread, handlers } = props;
  return (
    <li
      className="group/row relative flex min-w-0 items-center gap-2 px-3 py-1.5 pl-8.5 text-xs hover:bg-accent/40"
      onContextMenu={(event) => handlers.onMenu(thread, event)}
    >
      <button
        type="button"
        aria-label={thread.title}
        onClick={() => handlers.onOpen(refOf(thread))}
        className="absolute inset-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      />
      <span className="pointer-events-none relative flex min-w-0 flex-1 items-center gap-2">
        <ThreadProviderIcon entry={props.providerEntry} />
        <span className="min-w-0 flex-1 truncate text-sm">{thread.title}</span>
        <StatusPillText pill={resolveThreadStatusPill({ thread })} dotOnly />
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {relativeTime(thread, props.nowMs, messages)}
        </span>
      </span>
      {props.canStop && props.column === "working" && isStoppable(thread) ? (
        <span className="relative -my-1 -mr-1.5 opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 pointer-coarse:opacity-100">
          <CardAction label={gt`Stop`} onClick={() => handlers.onStop([thread])}>
            <SquareIcon />
          </CardAction>
        </span>
      ) : null}
    </li>
  );
}
