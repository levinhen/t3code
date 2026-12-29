import { useAtomValue } from "@effect/atom-react";
import type { WorkflowListTab } from "@t3tools/client-runtime/workflows";
import {
  groupWorkflowCatalog,
  parseWorkflowTrigger,
  workflowCatalog,
  type WorkflowCatalogEntry,
  type WorkflowTrigger,
} from "@t3tools/client-runtime/workflow-catalog";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowDefinitionFile, WorkflowHook, WorkflowSummary } from "@t3tools/contracts/workflow";
import type { WorkflowMachine } from "@t3tools/contracts/workflowMachine";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import { workflowNameInScope } from "@t3tools/shared/workflowScope";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT } from "gt-react";
import {
  CheckIcon,
  CircleDotIcon,
  ClockIcon,
  CopyIcon,
  EllipsisIcon,
  FileCode2Icon,
  HandIcon,
  HistoryIcon,
  PencilIcon,
  PlayIcon,
  WebhookIcon,
  WorkflowIcon,
} from "lucide-react";
import { lazy, Suspense, useState, type ReactNode } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useEnvironmentHttpBaseUrl } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { weekdayShortLabel } from "../settings/scheduledTasksSettings.logic";
import { useAskAgentForWorkflow } from "./WorkflowCreateMenu";
import { WorkflowMachineDiagram } from "./WorkflowMachineDiagram";
import { RelativeLabel, WorkflowChip, WorkflowStateWord } from "./WorkflowRunFeed";
import { WorkflowsEmpty } from "./WorkflowsEmpty";
import { WorkflowStartDialog } from "./WorkflowStartDialog";

// The form brings a TypeScript parser with it.
const WorkflowEditPanel = lazy(() => import("./WorkflowEditPanel"));

/** Every workflow the environment has registered: what starts it, how it last went, and Run. */
export function WorkflowCatalog({
  environmentId,
  onStarted,
  onOpenRuns,
  onOpenFile,
  editing,
  onEdit,
  onShowCode,
  onTemplate,
}: {
  readonly environmentId: EnvironmentId;
  readonly onStarted: (runId: string) => void;
  readonly onOpenRuns: (workflow: string, tab: WorkflowListTab) => void;
  /** A definitions file in the editor, or the list of them. */
  readonly onOpenFile: (file: string | null) => void;
  /** The workflow whose options are open in a form under its card. */
  readonly editing: string | null;
  readonly onEdit: (workflow: string | null) => void;
  /** A definitions file in the editor at `line`, from the form. */
  readonly onShowCode: (file: string, line?: number) => void;
  readonly onTemplate: () => void;
}) {
  const gt = useGT();
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const definition = useEnvironmentQuery(
    serverEnvironment.workflowDefinition({ environmentId, input: {} }),
  );
  const entries = live.data === null ? [] : workflowCatalog(live.data);
  const groups = groupWorkflowCatalog(entries);
  // A heading names a folder, so one only shows once some workflow is in a folder.
  const foldered = groups.some((group) => group.scope !== null);
  const hooked = entries.some((entry) =>
    entry.summary.triggers.some((text) => parseWorkflowTrigger(text).kind === "webhook"),
  );
  const hooks = useEnvironmentQuery(
    hooked ? serverEnvironment.workflowHooks({ environmentId, input: {} }) : null,
  );
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const canStart = useAtomValue(serverEnvironment.startWorkflowRun.permissionAtom(environmentId));
  const askAgent = useAskAgentForWorkflow(environmentId);
  const canWrite = useAtomValue(
    serverEnvironment.saveWorkflowDefinition.permissionAtom(environmentId),
  );
  const [starting, setStarting] = useState<WorkflowSummary | null>(null);
  // Which file defines each workflow, read from the files: the engine only knows names.
  const fileOf = new Map<string, WorkflowDefinitionFile>();
  for (const file of definition.data?.files ?? []) {
    for (const defined of file.workflows) fileOf.set(defined.replace(/@\d+$/, ""), file);
  }
  const revision = definition.data?.revision ?? 0;

  if (live.error) {
    return <WorkflowsEmpty title={gt`Could not load workflows`} description={live.error} />;
  }
  if (!live.data) {
    return (
      <p className="p-6 text-sm text-muted-foreground" role="status">
        <T>Loading workflows…</T>
      </p>
    );
  }
  const problem = live.data.definition?.problem ?? null;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {problem === null ? null : (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-3 border-b bg-destructive/4 px-4 py-2 text-xs"
        >
          <span className="min-w-0 flex-1 text-muted-foreground">
            <T>
              <span className="font-medium text-destructive-foreground">
                A workflow file has a problem.
              </span>{" "}
              The last version that did keeps running.
            </T>
          </span>
          <Button size="xs" variant="outline" onClick={() => onOpenFile(null)}>
            <T>Open the file</T>
          </Button>
        </div>
      )}
      {entries.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <WorkflowIcon />
              </EmptyMedia>
              <EmptyTitle>
                <T>No workflows yet</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>
                  A workflow ties agents, code, schedules and questions to you into one run that
                  survives restarts. It can start on a schedule, from a webhook, on new issues or
                  pull requests, or when you press Run here.
                </T>
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent className="flex-row justify-center">
              <Button size="sm" onClick={() => void askAgent()}>
                <T>Ask an agent to write one</T>
              </Button>
              {canWrite ? (
                <Button size="sm" variant="outline" onClick={onTemplate}>
                  <T>Start from a template</T>
                </Button>
              ) : null}
            </EmptyContent>
          </Empty>
        </div>
      ) : (
        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-3 sm:p-4">
            {groups.map((group) => (
              <section key={group.scope ?? ""} className="flex flex-col gap-2">
                {!foldered ? null : (
                  <h3 className="px-1 text-xs font-medium text-muted-foreground">
                    {group.scope ?? gt`Not tied to a project`}
                  </h3>
                )}
                <ul className="flex flex-col gap-2">
                  {group.entries.map((entry) => {
                    const { name } = entry.summary;
                    const defining = fileOf.get(name) ?? null;
                    const open = canWrite && defining !== null && editing === name;
                    return (
                      <WorkflowCard
                        key={name}
                        entry={entry}
                        file={defining?.name ?? null}
                        hooks={(hooks.data?.hooks ?? []).filter((hook) => hook.workflow === name)}
                        httpBaseUrl={httpBaseUrl}
                        canStart={canStart}
                        canEdit={canWrite}
                        editing={open}
                        onStart={() => setStarting(entry.summary)}
                        onEdit={() => onEdit(open ? null : name)}
                        onOpenRuns={(tab) => onOpenRuns(name, tab)}
                        onOpenFile={onOpenFile}
                        machine={
                          defining?.machines?.find(
                            (machine) =>
                              machine.workflow === name &&
                              (machine.version === null ||
                                machine.version === entry.summary.version),
                          ) ?? null
                        }
                        onShowCode={onShowCode}
                      >
                        {!open || defining === null ? null : (
                          <Suspense fallback={null}>
                            <WorkflowEditPanel
                              key={defining.name}
                              environmentId={environmentId}
                              workflow={name}
                              file={defining}
                              revision={revision}
                              onClose={() => onEdit(null)}
                              onShowCode={onShowCode}
                            />
                          </Suspense>
                        )}
                      </WorkflowCard>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        </div>
      )}
      {starting === null ? null : (
        <WorkflowStartDialog
          environmentId={environmentId}
          workflow={starting}
          onClose={() => setStarting(null)}
          onStarted={(runId) => {
            setStarting(null);
            onStarted(runId);
          }}
        />
      )}
    </div>
  );
}

function WorkflowCard({
  entry,
  file,
  hooks,
  httpBaseUrl,
  canStart,
  canEdit,
  editing,
  onStart,
  onEdit,
  onOpenRuns,
  onOpenFile,
  machine,
  onShowCode,
  children,
}: {
  readonly entry: WorkflowCatalogEntry;
  readonly file: string | null;
  readonly hooks: ReadonlyArray<WorkflowHook>;
  readonly httpBaseUrl: string | null;
  readonly canStart: boolean;
  readonly canEdit: boolean;
  /** Its options are open in a form under it. */
  readonly editing: boolean;
  readonly onStart: () => void;
  readonly onEdit: () => void;
  readonly onOpenRuns: (tab: WorkflowListTab) => void;
  readonly onOpenFile: (file: string) => void;
  readonly machine: WorkflowMachine | null;
  readonly onShowCode: (file: string, line?: number) => void;
  /** The form, while it is open. */
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { summary, needsYou, active, runs, lastRun } = entry;
  return (
    <li className="flex flex-col gap-2 rounded-lg border bg-card px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <WorkflowChip name={summary.name} />
        <SharedTooltipTrigger
          label={summary.name}
          render={<span className="min-w-0 truncate text-sm font-medium" />}
        >
          {workflowNameInScope(summary.name)}
        </SharedTooltipTrigger>
        <span className="shrink-0 truncate text-xs text-muted-foreground">
          {file === null ? `v${summary.version}` : `v${summary.version} · ${file}`}
        </span>
        <span className="flex-1" />
        {needsYou === 0 ? null : (
          <button
            type="button"
            onClick={() => onOpenRuns("needs-you")}
            className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-sm text-xs text-warning-foreground hover:underline"
          >
            <span aria-hidden className="size-1.5 rounded-full bg-warning" />
            {gt`${{ count: needsYou }} waiting on you`}
          </button>
        )}
        {active === 0 ? null : (
          <button
            type="button"
            onClick={() => onOpenRuns("running")}
            className="hidden shrink-0 cursor-pointer items-center gap-1.5 rounded-sm text-xs text-muted-foreground hover:underline sm:flex"
          >
            <span aria-hidden className="size-1.5 rounded-full bg-info" />
            {gt`${{ count: active }} open`}
          </button>
        )}
        {file === null || !canEdit ? null : (
          <Button
            size="xs"
            variant="outline"
            aria-label={gt({ context: "verb, change a workflow's options" })`Edit`}
            aria-expanded={editing}
            data-pressed={editing ? "" : undefined}
            onClick={onEdit}
          >
            <PencilIcon />
            <span className="hidden sm:inline">
              <T context="verb, change a workflow's options">Edit</T>
            </span>
          </Button>
        )}
        <Button size="xs" variant="outline" disabled={!canStart} onClick={onStart}>
          <PlayIcon />
          <T context="start a workflow run">Run</T>
        </Button>
        {runs === 0 && file === null ? null : (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`More for ${{ name: summary.name }}`}
                />
              }
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              {runs === 0 ? null : (
                <MenuItem
                  onClick={() =>
                    onOpenRuns(needsYou > 0 ? "needs-you" : active > 0 ? "running" : "all")
                  }
                >
                  <HistoryIcon />
                  <T>View its runs</T>
                </MenuItem>
              )}
              {file === null ? null : (
                <MenuItem onClick={() => onOpenFile(file)}>
                  <FileCode2Icon />
                  {gt`Open ${{ file }}`}
                </MenuItem>
              )}
            </MenuPopup>
          </Menu>
        )}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {summary.triggers.length === 0 ? (
          <TriggerChip icon={<HandIcon />}>
            <T context="a workflow that only starts when someone presses Run">By hand</T>
          </TriggerChip>
        ) : (
          summary.triggers.map((text) => {
            const trigger = parseWorkflowTrigger(text);
            return (
              <TriggerChip key={text} icon={triggerIcon(trigger)}>
                <TriggerText trigger={trigger} />
              </TriggerChip>
            );
          })
        )}
        <span className="ms-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          {lastRun === null ? (
            <T>Never run</T>
          ) : (
            <>
              <T context="before the state and time of a workflow's newest run">Last run</T>
              <WorkflowStateWord node={{ run: lastRun, children: [], questions: [] }} />
              <span aria-hidden>·</span>
              <RelativeLabel value={lastRun.startedAt} />
            </>
          )}
        </span>
      </div>
      {machine === null || machine.body.length === 0 ? null : (
        <WorkflowMachineDiagram
          machine={machine}
          className="rounded-lg border bg-muted/25"
          {...(file === null ? {} : { onLine: (line) => onShowCode(file, line) })}
        />
      )}
      {hooks.map((hook) => (
        <HookAddress key={hook.name} hook={hook} httpBaseUrl={httpBaseUrl} />
      ))}
      {children}
    </li>
  );
}

function TriggerChip({
  icon,
  children,
}: {
  readonly icon: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <span className="inline-flex h-5 max-w-full items-center gap-1 rounded-full bg-muted px-2 text-xs text-muted-foreground [&_svg]:size-3 [&_svg]:shrink-0">
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}

function triggerIcon(trigger: WorkflowTrigger): ReactNode {
  switch (trigger.kind) {
    case "every":
    case "daily":
      return <ClockIcon />;
    case "webhook":
      return <WebhookIcon />;
    case "issues":
      return <CircleDotIcon />;
    case "pull-requests":
      return <PullRequestGlyph.pullRequest />;
    case "other":
      return null;
  }
}

function TriggerText({ trigger }: { readonly trigger: WorkflowTrigger }) {
  const gt = useGT();
  switch (trigger.kind) {
    case "every":
      return gt`Every ${{ interval: trigger.interval }}`;
    case "daily":
      return trigger.weekdays.length === 0
        ? gt`Daily at ${{ time: trigger.time }}`
        : gt`${{ time: trigger.time }} on ${{
            days: trigger.weekdays.map((day) => weekdayShortLabel(day)).join(", "),
          }}`;
    case "webhook":
      return gt`Webhook ${{ name: trigger.name }}`;
    case "issues":
      return gt`New issues in ${{ project: trigger.project }}`;
    case "pull-requests":
      return gt`New pull requests in ${{ project: trigger.project }}`;
    case "other":
      return trigger.text;
  }
}

const COPY_TARGET = {
  target: "workflow webhook URL",
  unavailableMessage: msg("Clipboard API is unavailable while copying webhook URL."),
  failureMessage: msg("Failed to copy webhook URL to the clipboard."),
};

/** A hook's address with its secret hidden; Copy gives the whole of it. */
function HookAddress({
  hook,
  httpBaseUrl,
}: {
  readonly hook: WorkflowHook;
  readonly httpBaseUrl: string | null;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({ target: COPY_TARGET });
  const url = httpBaseUrl === null ? null : new URL(hook.path, httpBaseUrl);
  const shown = `${url?.origin ?? ""}${hook.path.replace(/\/[^/]+$/, "/••••••")}`;
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-md bg-muted/60 py-1 ps-2 pe-1 text-xs">
      <WebhookIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      <span className="shrink-0 text-muted-foreground">{hook.name}</span>
      <code className="min-w-0 flex-1 truncate font-mono">{shown}</code>
      {url !== null && isLocalLoopbackHost(url.hostname) ? (
        <span className="hidden shrink-0 text-muted-foreground sm:inline">
          <T>Only this computer can call it</T>
        </span>
      ) : null}
      <Button
        size="icon-xs"
        variant="ghost"
        disabled={url === null}
        aria-label={gt`Copy the address of webhook ${{ name: hook.name }}`}
        onClick={() => {
          if (url !== null) copyToClipboard(url.href, undefined);
        }}
      >
        {isCopied ? <CheckIcon /> : <CopyIcon />}
      </Button>
    </div>
  );
}

/** Workflows are off on this server: what they would do, and the switch that turns them on. */
export function WorkflowsOff({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const canChange = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.updateSettings, "turn on workflows");
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <WorkflowIcon />
          </EmptyMedia>
          <EmptyTitle>
            <T>Workflows are off</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>
              When on, this server runs the files in its workflows folder: on a schedule, from a
              webhook, on new issues or pull requests, or when you press Run. Runs pick up where
              they left off after a restart.
            </T>
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button
            size="sm"
            disabled={!canChange || busy}
            onClick={async () => {
              setBusy(true);
              await update({ environmentId, input: { patch: { workflowsEnabled: true } } });
              setBusy(false);
            }}
          >
            {busy ? <Spinner size="xs" /> : null}
            <T>Turn on workflows</T>
          </Button>
          <p className="text-xs text-muted-foreground">
            <T>
              The switch is also in{" "}
              <Link to="/settings/scheduled-tasks" className="underline underline-offset-2">
                Settings → Scheduled tasks
              </Link>
              .
            </T>
          </p>
        </EmptyContent>
      </Empty>
    </div>
  );
}
