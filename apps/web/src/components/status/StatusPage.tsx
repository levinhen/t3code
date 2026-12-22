import { useAtomValue } from "@effect/atom-react";
import {
  statusBoardForProject,
  statusCardCount,
  statusCardProjectKey,
  statusCardSubCount,
  STATUS_COLUMNS,
  type StatusCard,
  type StatusColumn,
  type StatusSubGroupCard,
} from "@t3tools/client-runtime/state/status-board";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { isBacklogReminderDue, splitDueBacklogItems } from "@t3tools/client-runtime/state/backlog";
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
  type ReactNode,
} from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { isElectron } from "../../env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadActionMenu } from "../../hooks/useThreadActionMenu";
import { useThreadActions } from "../../hooks/useThreadActions";
import type { MessageResolver } from "../../i18n/messages";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useBacklogItems } from "../../state/backlog";
import { withCardActivity } from "../../state/behaviorLog";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { useStatusBoard } from "../../state/statusBoard";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { goToFirstNeedsYou } from "../../shortcuts/nextNeedsYouCommand";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { SidebarThreadSummary } from "../../types";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { resolveThreadStatusPill, type ThreadStatusPill } from "../Sidebar.logic";
import { sidebarProviderEntriesAtom } from "../Sidebar";
import { SidebarThreadFamilyMount } from "../sidebar/SidebarSubagentTreeRow";
import type { SidebarProviderEntry } from "../sidebar/SidebarThreadRow";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarInset } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { BacklogItemRow, StatusBacklogSection, useBacklogActions } from "./StatusBacklog";
import { CardAction, CardToolbar, FoldHeader, RowList } from "./statusCardParts";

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

/** Ready-to-settle threads quiet for longer than this read as old. */
const OLD_IDLE_MS = 24 * 60 * 60 * 1000;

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

/** The thread a card opens and names: a sub group's parent, or its newest sub. */
const leadThreadOf = (card: StatusCard) =>
  card.kind === "thread" ? card.thread : (card.parent ?? card.threads[0] ?? null);

const activityMsOf = (thread: SidebarThreadSummary | null) => {
  const timestamp = thread === null ? null : resolveThreadActivityTimestamp(thread);
  return timestamp === null ? Number.NaN : Date.parse(timestamp);
};

const countOf = (cards: ReadonlyArray<StatusCard>) =>
  cards.reduce((total, card) => total + statusCardCount(card), 0);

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
  const fullBoard = useStatusBoard();
  const backlogItems = useBacklogItems();
  const backlog = useBacklogActions();
  const recordNextStep = useAtomCommand(orchestrationEnvironment.v2.recordNextStepActivity, {
    reportFailure: false,
    reportDefect: false,
  });
  const projects = useProjects();
  const providerEntries = useAtomValue(sidebarProviderEntriesAtom);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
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
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [idleOpen, setIdleOpen] = useState(false);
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

  const handlers = withCardActivity({ onOpen, onMenu, onSettle, onStop, onContinue, onPutOff });
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const projectByKey = new Map(
    projects.map(
      (project) =>
        [scopedProjectKey(scopeProjectRef(project.environmentId, project.id)), project] as const,
    ),
  );
  const backlogProjectKeyOf = (entry: (typeof backlogItems)[number]) =>
    scopedProjectKey(scopeProjectRef(entry.environmentId, entry.item.projectId));

  // Chips for the projects that have anything on the board, busiest first.
  const projectCounts = new Map<string, number>();
  for (const column of STATUS_COLUMNS) {
    for (const card of fullBoard[column]) {
      const key = statusCardProjectKey(card);
      if (key !== null)
        projectCounts.set(key, (projectCounts.get(key) ?? 0) + statusCardCount(card));
    }
  }
  for (const entry of backlogItems) {
    const key = backlogProjectKeyOf(entry);
    const due = isBacklogReminderDue(entry.item, nowMs) ? 1 : 0;
    projectCounts.set(key, (projectCounts.get(key) ?? 0) + due);
  }
  if (projectFilter !== null && !projectCounts.has(projectFilter))
    projectCounts.set(projectFilter, 0);
  const projectChips = [...projectCounts]
    .filter(([key]) => projectByKey.has(key))
    .sort((left, right) => right[1] - left[1]);

  const board = statusBoardForProject(fullBoard, projectFilter);
  const shownBacklog = splitDueBacklogItems(
    projectFilter === null
      ? backlogItems
      : backlogItems.filter((entry) => backlogProjectKeyOf(entry) === projectFilter),
    nowMs,
  );
  // With one project picked, rows leave its name out.
  const projectTitleOf = (thread: SidebarThreadSummary) =>
    projectFilter === null
      ? (projectByKey.get(scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)))
          ?.title ?? null)
      : null;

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
  const counts = {
    attention: countOf(board.attention),
    working: countOf(board.working),
    done: countOf(board.done),
    continue: countOf(board.continue),
    idle: countOf(board.idle),
  };
  const remindersTitle = gt({
    context: "status page section: To start items whose reminder time has come",
  })`Reminders`;
  const waitingThreads = counts.attention + counts.done + counts.continue;
  const waiting = waitingThreads + shownBacklog.due.length;
  const breakdown = [
    ...(["attention", "done", "continue"] as const)
      .filter((column) => counts[column] > 0)
      .map((column) => `${columnTitle[column]} ${counts[column]}`),
    ...(shownBacklog.due.length > 0 ? [`${remindersTitle} ${shownBacklog.due.length}`] : []),
    ...(counts.working > 0 ? [`${columnTitle.working} ${counts.working}`] : []),
  ].join(" · ");
  const nextShortcut = shortcutLabelForCommand(keybindings, "thread.nextNeedsYou");

  // New items go under the picked project, else the one the user worked in last.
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
    projectFilter ??
    (latestThread === null
      ? null
      : scopedProjectKey(scopeProjectRef(latestThread.environmentId, latestThread.projectId)));

  const renderCard = (column: StatusColumn, card: StatusCard, quiet = false) =>
    card.kind === "thread" ? (
      <StatusThreadRow
        key={card.key}
        column={column}
        thread={card.thread}
        parent={card.parent}
        subCount={statusCardSubCount(card)}
        nextStep={card.nextStep}
        providerEntry={providerEntryOf(providerEntries, card.thread)}
        projectTitle={projectTitleOf(card.thread)}
        quiet={quiet}
        nowMs={nowMs}
        handlers={handlers}
      />
    ) : (
      <StatusSubGroupRow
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
    );
  const renderSection = (column: "attention" | "done" | "continue") =>
    board[column].length === 0 ? null : (
      <section key={column} data-status-column={column} aria-label={columnTitle[column]}>
        <SectionHeader
          dotClass={COLUMN_DOT[column]}
          title={columnTitle[column]}
          count={counts[column]}
        />
        <RowList hot={column === "attention"}>
          {board[column].map((card) => renderCard(column, card))}
        </RowList>
      </section>
    );

  const isOld = (card: StatusCard) => nowMs - activityMsOf(leadThreadOf(card)) > OLD_IDLE_MS;
  const recentIdle = board.idle.filter((card) => !isOld(card));
  const oldIdle = board.idle.filter(isOld);
  const settleable = board.idle.flatMap((card) =>
    card.kind === "thread" &&
    card.parent === null &&
    card.thread.settledOverride !== "settled" &&
    readEnvironmentScope(card.thread.environmentId, AuthOrchestrationOperateScope)
      ? [refOf(card.thread)]
      : [],
  );

  return (
    <SidebarInset
      {...workspaceAreaProps("status", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <h1 className="shrink-0 truncate text-sm font-medium">
            <T context="page that lists threads by what they are doing">Status</T>
          </h1>
          {projectChips.length > 1 || projectFilter !== null ? (
            <div
              role="group"
              aria-label={gt`Filter by project`}
              className="ml-auto flex min-w-0 items-center gap-1 overflow-x-auto [-webkit-app-region:no-drag] [scrollbar-width:none]"
            >
              <ProjectChip
                label={gt({ context: "status page filter chip: every project" })`All`}
                count={null}
                selected={projectFilter === null}
                onSelect={() => setProjectFilter(null)}
              />
              {projectChips.map(([key, count]) => (
                <ProjectChip
                  key={key}
                  label={projectByKey.get(key)?.title ?? key}
                  count={count}
                  selected={projectFilter === key}
                  onSelect={() => setProjectFilter(projectFilter === key ? null : key)}
                />
              ))}
            </div>
          ) : null}
        </WorkspacePageHeader>
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 pt-5 pb-10">
            <div className="flex min-w-0 items-center gap-4">
              <div className="min-w-0 flex-1">
                <p className="text-xl font-semibold tracking-tight">
                  {waiting === 0
                    ? gt`Nothing waiting on you`
                    : waitingThreads === 0
                      ? gt`${plural(
                          { count: waiting },
                          {
                            one: part`${{ count: waiting }} reminder waiting on you`,
                            other: part`${{ count: waiting }} reminders waiting on you`,
                          },
                        )}`
                      : waiting === waitingThreads
                        ? gt`${plural(
                            { count: waiting },
                            {
                              one: part`${{ count: waiting }} thread waiting on you`,
                              other: part`${{ count: waiting }} threads waiting on you`,
                            },
                          )}`
                        : gt`${{ count: waiting }} things waiting on you`}
                </p>
                {breakdown === "" ? null : (
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{breakdown}</p>
                )}
              </div>
              {waitingThreads > 0 ? (
                <SharedTooltipTrigger
                  label={`${gt`Open the first thread here, then use Next in the thread's title bar`}${nextShortcut ? ` (${nextShortcut})` : ""}`}
                  render={
                    <Button size="sm" onClick={() => goToFirstNeedsYou(router, m, projectFilter)} />
                  }
                >
                  {gt`Start with the first`}
                </SharedTooltipTrigger>
              ) : null}
            </div>
            {renderSection("attention")}
            {shownBacklog.due.length === 0 ? null : (
              <section data-status-column="reminders" aria-label={remindersTitle}>
                <SectionHeader
                  dotClass="bg-warning"
                  title={remindersTitle}
                  count={shownBacklog.due.length}
                />
                <RowList hot>
                  {shownBacklog.due.map((entry) => (
                    <BacklogItemRow
                      key={`${entry.environmentId}:${entry.item.id}`}
                      entry={entry}
                      projectTitle={projectByKey.get(backlogProjectKeyOf(entry))?.title ?? null}
                      nowMs={nowMs}
                      onStart={backlog.start}
                      onRemove={(removed) => backlog.remove(removed, gt`Removed from To start`)}
                      onSetReminder={backlog.setReminder}
                    />
                  ))}
                </RowList>
              </section>
            )}
            {renderSection("done")}
            {renderSection("continue")}
            {board.working.length === 0 ? null : (
              <section data-status-column="working" aria-label={columnTitle.working}>
                <SectionHeader
                  dotClass={COLUMN_DOT.working}
                  title={columnTitle.working}
                  count={counts.working}
                />
                <div className="flex flex-wrap gap-1.5">
                  {board.working.map((card) => (
                    <StatusRunningChip
                      key={card.key}
                      card={card}
                      providerEntries={providerEntries}
                      nowMs={nowMs}
                      handlers={handlers}
                    />
                  ))}
                </div>
              </section>
            )}
            <div className="flex flex-col gap-1 border-t pt-2">
              <section data-status-column="idle" aria-label={columnTitle.idle}>
                <FoldHeader
                  open={idleOpen}
                  onToggle={() => setIdleOpen(!idleOpen)}
                  marker={
                    <span aria-hidden className={cn("size-2 rounded-full", COLUMN_DOT.idle)} />
                  }
                  title={columnTitle.idle}
                  count={counts.idle}
                  detail={
                    oldIdle.length === 0
                      ? null
                      : gt`${{ count: countOf(oldIdle) }} untouched for over a day`
                  }
                  action={
                    settleable.length === 0 ? null : (
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        onClick={() => {
                          for (const threadRef of settleable) handlers.onSettle(threadRef);
                        }}
                      >
                        {gt`Settle all`}
                      </Button>
                    )
                  }
                />
                {idleOpen && board.idle.length > 0 ? (
                  <div className="mt-1 mb-2 flex flex-col gap-2">
                    {recentIdle.length === 0 ? null : (
                      <RowList>{recentIdle.map((card) => renderCard("idle", card))}</RowList>
                    )}
                    {oldIdle.length === 0 ? null : (
                      <>
                        <p className="px-1 text-xs text-muted-foreground">
                          <T context="status page: ready-to-settle threads untouched for over a day">
                            Older
                          </T>
                        </p>
                        <RowList>{oldIdle.map((card) => renderCard("idle", card, true))}</RowList>
                      </>
                    )}
                  </div>
                ) : null}
              </section>
              <StatusBacklogSection
                items={shownBacklog.rest}
                projects={projects}
                defaultProjectKey={defaultProjectKey}
                addRequest={props.addRequest}
                onAddRequestDone={props.onAddRequestDone}
                nowMs={nowMs}
                hasDueReminders={shownBacklog.due.length > 0}
              />
            </div>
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

function ProjectChip(props: {
  readonly label: string;
  readonly count: number | null;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={props.selected}
      onClick={props.onSelect}
      className={cn(
        "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        props.selected
          ? "border-transparent bg-secondary text-foreground"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      <span className="max-w-40 truncate">{props.label}</span>
      {props.count === null ? null : <span className="tabular-nums opacity-65">{props.count}</span>}
    </button>
  );
}

function SectionHeader(props: {
  readonly dotClass: string;
  readonly title: string;
  readonly count: number;
}) {
  return (
    <header className="flex h-5 items-center gap-2 px-1 pb-1.5 text-xs font-medium text-muted-foreground">
      <span aria-hidden className={cn("size-2 rounded-full", props.dotClass)} />
      <span className="text-foreground">{props.title}</span>
      <span className="tabular-nums">{props.count}</span>
    </header>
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
  return timestamp === null ? "" : formatRelativeTimeLabel(timestamp, resolve, nowMs);
}

/** Hover-only actions that sit in a row's action strip instead of floating over it. */
function HoverActions(props: { readonly children: ReactNode }) {
  return (
    <span className="flex items-center opacity-0 transition-opacity group-hover/card:opacity-100 group-focus-within/card:opacity-100 pointer-coarse:opacity-100">
      {props.children}
    </span>
  );
}

const StatusThreadRow = memo(function StatusThreadRow(props: {
  readonly column: StatusColumn;
  readonly thread: SidebarThreadSummary;
  readonly parent: SidebarThreadSummary | null;
  /** Subs folded into this row, shown as a count. */
  readonly subCount: number;
  readonly nextStep: NextStepOffer | null;
  readonly providerEntry: SidebarProviderEntry | null;
  /** Null leaves the project out, as when the page shows one project. */
  readonly projectTitle: string | null;
  /** Dims the title, for old threads ready to settle. */
  readonly quiet: boolean;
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
  const time = relativeTime(thread, props.nowMs, messages);
  // Threads waiting on the user say why on a line of their own; subs name their parent there.
  const detailLine = props.column === "attention" || parent !== null;
  const step = denied ? null : nextStep;
  const inlineActions = props.column === "attention" || step !== null;
  const secondary = (
    <>
      {canSettle ? (
        <CardAction label={gt`Settle thread`} onClick={() => handlers.onSettle(threadRef)}>
          <CheckIcon />
        </CardAction>
      ) : null}
      <CardAction label={gt`Thread actions`} onClick={(event) => handlers.onMenu(thread, event)}>
        <EllipsisIcon />
      </CardAction>
    </>
  );
  return (
    <div
      data-status-card="thread"
      onContextMenu={(event) => handlers.onMenu(thread, event)}
      className="group/card relative transition-colors hover:bg-accent/40"
    >
      <button
        type="button"
        aria-label={thread.title}
        onClick={() => handlers.onOpen(threadRef)}
        className="absolute inset-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      />
      <div className="pointer-events-none relative flex min-w-0 items-center gap-3 px-3 py-2.5">
        <span className={cn("flex shrink-0", (detailLine || step !== null) && "self-start pt-0.5")}>
          <ThreadProviderIcon entry={props.providerEntry} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                "min-w-0 truncate text-sm",
                props.quiet ? "text-muted-foreground" : "font-medium",
              )}
            >
              {thread.title}
            </span>
            {props.subCount === 0 ? null : <SubCountBadge count={props.subCount} />}
            {detailLine || props.projectTitle === null ? null : (
              <span className="min-w-0 shrink-[2] truncate text-xs text-muted-foreground">
                {props.projectTitle}
              </span>
            )}
            <span className="ml-auto shrink-0 pl-1 text-xs tabular-nums text-muted-foreground">
              {time}
            </span>
          </div>
          {detailLine ? (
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
          ) : null}
          {step === null ? null : (
            <div className="flex min-w-0 items-start gap-1.5 text-xs text-foreground/80">
              <LightbulbIcon aria-hidden className="mt-px size-3.5 shrink-0 text-icon-muted" />
              <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{step.prompt}</span>
              {step.stepCount > 1 ? (
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  +{step.stepCount - 1}
                </span>
              ) : null}
            </div>
          )}
        </div>
        {inlineActions ? (
          <div className="pointer-events-auto flex shrink-0 items-center gap-1">
            {step === null ? (
              <Button size="xs" variant="outline" onClick={() => handlers.onOpen(threadRef)}>
                {gt({ context: "status page: open a thread waiting on the user" })`Open`}
              </Button>
            ) : (
              <>
                <SharedTooltipTrigger
                  label={gt`Continue with the next step`}
                  render={
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => handlers.onContinue(thread, step)}
                    />
                  }
                >
                  {gt({ context: "status page: take the next step an agent offered" })`Continue`}
                </SharedTooltipTrigger>
                <SharedTooltipTrigger
                  label={gt`Save the next step to To start`}
                  render={
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      onClick={() => handlers.onPutOff(thread, step)}
                    />
                  }
                >
                  {gt({ context: "status page: save an offered next step to To start" })`Later`}
                </SharedTooltipTrigger>
              </>
            )}
            <HoverActions>{secondary}</HoverActions>
          </div>
        ) : null}
      </div>
      {inlineActions ? null : <CardToolbar>{secondary}</CardToolbar>}
    </div>
  );
});

function SubCountBadge(props: { readonly count: number }) {
  const gt = useGT();
  const { count } = props;
  return (
    <span className="shrink-0 rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">
      {gt`${plural({ count }, { one: part`${{ count }} sub`, other: part`${{ count }} subs` })}`}
    </span>
  );
}

/** A thread at work, small enough that the running ones fit a line or two. */
const StatusRunningChip = memo(function StatusRunningChip(props: {
  readonly card: StatusCard;
  readonly providerEntries: ProviderEntries;
  readonly nowMs: number;
  readonly handlers: CardHandlers;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { card, handlers } = props;
  const lead = leadThreadOf(card);
  const denied = useEnvironmentScopeDenied(
    lead?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  if (lead === null) return null;
  const members = card.kind === "thread" ? [card.thread, ...card.subs] : card.threads;
  const stoppable = denied ? [] : members.filter(isStoppable);
  const count = card.kind === "thread" ? statusCardSubCount(card) : statusCardCount(card);
  // A family kept at work by its subs dates from the sub that runs, not the idle top thread.
  const startedAt = (members.find(isStoppable) ?? members[0])?.latestRun?.startedAt ?? null;
  const time =
    startedAt === null
      ? relativeTime(lead, props.nowMs, messages)
      : formatRelativeTimeLabel(startedAt, messages, props.nowMs);
  const subsLabel =
    count === 0
      ? null
      : gt`${plural({ count }, { one: part`${{ count }} sub`, other: part`${{ count }} subs` })}`;
  return (
    <div
      data-status-card={card.kind === "thread" ? "thread" : "subs"}
      onContextMenu={(event) => handlers.onMenu(lead, event)}
      className="group/chip relative inline-flex max-w-full min-w-0 items-center rounded-full border bg-card text-xs shadow-xs/5 transition-colors hover:bg-accent/40"
    >
      <button
        type="button"
        aria-label={subsLabel === null ? lead.title : `${lead.title}, ${subsLabel}`}
        onClick={() => handlers.onOpen(refOf(lead))}
        className="absolute inset-0 cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      />
      <span className="pointer-events-none relative flex min-w-0 items-center gap-1.5 py-1 pr-2 pl-1.5">
        {card.kind === "subs" ? (
          <ListTreeIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ThreadProviderIcon entry={providerEntryOf(props.providerEntries, lead)} />
        )}
        <span className="max-w-64 min-w-0 truncate">{lead.title}</span>
        {subsLabel === null ? null : <SubCountBadge count={count} />}
        <span className="grid shrink-0 place-items-center *:col-start-1 *:row-start-1">
          <span
            className={cn(
              "tabular-nums text-muted-foreground",
              stoppable.length > 0 &&
                "group-hover/chip:invisible group-focus-within/chip:invisible pointer-coarse:invisible",
            )}
          >
            {time}
          </span>
          {stoppable.length === 0 ? null : (
            <span className="pointer-events-auto invisible -my-1 group-hover/chip:visible group-focus-within/chip:visible pointer-coarse:visible">
              <CardAction
                label={
                  card.kind === "thread"
                    ? gt`Stop`
                    : gt`${plural(
                        { count: stoppable.length },
                        {
                          one: part`Stop ${{ count: stoppable.length }} sub`,
                          other: part`Stop ${{ count: stoppable.length }} subs`,
                        },
                      )}`
                }
                onClick={() => handlers.onStop(stoppable)}
              >
                <SquareIcon />
              </CardAction>
            </span>
          )}
        </span>
      </span>
    </div>
  );
});

const StatusSubGroupRow = memo(function StatusSubGroupRow(props: {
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
    <div data-status-card="subs">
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
