import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  projectThreadUsage,
  type UsageAmount,
  type UsageProjectRow,
  type UsageThreadNode,
  type UsageThreadRow,
} from "@t3tools/client-runtime/state/usage-by-thread";
import { scratchProjectDefaultLabel } from "@t3tools/client-runtime/state/scratch-project-title";
import type { EnvironmentUsageStatus } from "@t3tools/client-runtime/state/usage-selection";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import { textDirection } from "@t3tools/shared/textDirection";
import { formatCount, formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import type { MergedUsage } from "@t3tools/shared/usageMerge";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import { ChevronDownIcon, FolderIcon, InfoIcon, XIcon } from "lucide-react";
import { Fragment, useState } from "react";

import { cn } from "../../lib/utils";
import { resolveThreadOpenRoute } from "../../lib/sideChatPane";
import { readThreadShell, useProject } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button, InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { PROVIDER_PRESENTATION } from "./usageProviders";

type Metric = "tokens" | "cost";

const COLLAPSED_THREADS = 10;
const COLLAPSED_PROJECTS = 8;

const metricValue = (amount: UsageAmount, metric: Metric) =>
  metric === "tokens" ? amount.totalTokens : amount.costUsd;

const isUnpriced = (amount: UsageAmount) =>
  amount.totalTokens > 0 && amount.unpricedTokens >= amount.totalTokens;

/** What each project and thread used, with child threads counted under the thread that lists them. */
export function UsageProjects({
  environments,
  hiddenProviders,
  metric,
  merged,
  className,
}: {
  readonly environments: readonly EnvironmentUsageStatus[];
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly metric: Metric;
  readonly merged: Pick<MergedUsage, "costUsd" | "totalTokens">;
  readonly className?: string;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const usage = projectThreadUsage(environments, hiddenProviders, metric);
  if (usage === null || usage.threads.length === 0) return null;

  const pageTotal = metric === "tokens" ? merged.totalTokens : merged.costUsd;
  const selected = usage.projects.find(({ key }) => key === selectedKey) ?? null;
  return (
    <section className={cn("grid gap-6 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]", className)}>
      <UsageProjectList
        projects={usage.projects}
        selectedKey={selected?.key ?? null}
        onSelect={setSelectedKey}
        metric={metric}
        pageTotal={pageTotal}
        other={{
          costUsd: Math.max(0, merged.costUsd - usage.total.costUsd),
          totalTokens: Math.max(0, merged.totalTokens - usage.total.totalTokens),
          unpricedTokens: 0,
        }}
      />
      <UsageThreadTable
        key={selected?.key ?? "all"}
        threads={
          selected === null
            ? usage.threads
            : usage.threads.filter(({ projectKey }) => projectKey === selected.key)
        }
        projects={usage.projects}
        filter={selected}
        onClearFilter={() => setSelectedKey(null)}
        metric={metric}
        pageTotal={pageTotal}
      />
    </section>
  );
}

function UsageProjectList({
  projects,
  selectedKey,
  onSelect,
  metric,
  pageTotal,
  other,
}: {
  readonly projects: readonly UsageProjectRow[];
  readonly selectedKey: string | null;
  readonly onSelect: (key: string | null) => void;
  readonly metric: Metric;
  readonly pageTotal: number;
  readonly other: UsageAmount;
}) {
  const gt = useGT();
  const [showAll, setShowAll] = useState(false);
  const named = new Set(projects.map(({ environmentId }) => environmentId)).size > 1;
  // One hidden row would take the space of the button that shows it.
  const collapsible = projects.length > COLLAPSED_PROJECTS + 1;
  const shown = collapsible && !showAll ? projects.slice(0, COLLAPSED_PROJECTS) : projects;
  // The page rounds to cents, so less than one would read as nothing.
  const hasOther = metric === "tokens" ? other.totalTokens > 0 : other.costUsd >= 0.01;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h2 className="text-sm font-medium text-foreground">
        <T>Projects</T>
      </h2>
      <div className="-mx-2 flex flex-col">
        {shown.map((project) => (
          <button
            key={project.key}
            type="button"
            aria-pressed={project.key === selectedKey}
            onClick={() => onSelect(project.key === selectedKey ? null : project.key)}
            className="flex flex-col gap-1.5 rounded-md px-2 py-2 text-left text-sm outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-accent"
          >
            <span className="flex w-full items-center gap-2">
              <UsageProjectIcon project={project} />
              <span
                dir={textDirection(project.title ?? "")}
                className="min-w-0 flex-1 truncate text-foreground"
              >
                <UsageProjectTitle project={project} />
                {named ? (
                  <span className="text-xs text-muted-foreground">
                    {" · "}
                    <bdi>{project.environmentLabel}</bdi>
                  </span>
                ) : null}
              </span>
              <UsageFigure amount={project.total} metric={metric} />
            </span>
            <UsageShareLine value={metricValue(project.total, metric)} total={pageTotal} />
          </button>
        ))}
        {hasOther ? (
          <div className="flex flex-col gap-1.5 px-2 py-2 text-sm">
            <span className="flex w-full items-center gap-2 text-muted-foreground">
              <span className="flex min-w-0 flex-1 items-center gap-1">
                <span className="truncate">
                  <T>Other usage</T>
                </span>
                <Popover>
                  <PopoverTrigger
                    openOnHover
                    render={<InlineButton tone="muted" />}
                    aria-label={gt`Other usage details`}
                  >
                    <InfoIcon className="size-3" aria-hidden />
                  </PopoverTrigger>
                  <PopoverPopup side="top" tooltipStyle>
                    <T>Not tied to a thread, such as sessions started in a terminal.</T>
                  </PopoverPopup>
                </Popover>
              </span>
              <UsageFigure amount={other} metric={metric} />
            </span>
            <UsageShareLine value={metricValue(other, metric)} total={pageTotal} />
          </div>
        ) : null}
      </div>
      {collapsible ? (
        <div className="-ml-2">
          <Button size="xs" variant="ghost-muted" onClick={() => setShowAll(!showAll)}>
            {showAll ? gt`Show less` : gt`Show all ${{ count: projects.length }}`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function UsageProjectTitle({ project }: { readonly project: UsageProjectRow }) {
  const gt = useGT();
  const m = useMessages();
  const known = useProject(scopeProjectRef(project.environmentId, project.projectId));
  return (
    (known === null ? null : scratchProjectDefaultLabel(known, m)) ??
    project.title ??
    gt`Removed project`
  );
}

function UsageProjectIcon({ project }: { readonly project: UsageProjectRow }) {
  const known = useProject(scopeProjectRef(project.environmentId, project.projectId));
  return known === null ? (
    <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
  ) : (
    <ProjectFavicon project={known} className="size-4" />
  );
}

function UsageShareLine({ value, total }: { readonly value: number; readonly total: number }) {
  return (
    <span aria-hidden className="block h-0.5 w-full rounded-full bg-muted">
      {value > 0 && total > 0 ? (
        <span
          className="block h-full rounded-full bg-foreground/50"
          style={{ width: `max(0.25rem, ${Math.min(100, (value / total) * 100)}%)` }}
        />
      ) : null}
    </span>
  );
}

function UsageFigure({
  amount,
  metric,
}: {
  readonly amount: UsageAmount;
  readonly metric: Metric;
}) {
  const locale = useLocale();
  if (metric === "cost" && isUnpriced(amount)) {
    return (
      <span className="shrink-0 text-muted-foreground">
        <T>Unpriced</T>
      </span>
    );
  }
  return (
    <span className="shrink-0 font-medium text-foreground tabular-nums">
      {metric === "tokens"
        ? formatTokens(amount.totalTokens, locale)
        : formatUsd(amount.costUsd, locale)}
    </span>
  );
}

function UsageThreadTable({
  threads,
  projects,
  filter,
  onClearFilter,
  metric,
  pageTotal,
}: {
  readonly threads: readonly UsageThreadRow[];
  readonly projects: readonly UsageProjectRow[];
  /** The one project `threads` comes from, or null for all of them. */
  readonly filter: UsageProjectRow | null;
  readonly onClearFilter: () => void;
  readonly metric: Metric;
  readonly pageTotal: number;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [showAll, setShowAll] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const collapsible = threads.length > COLLAPSED_THREADS + 1;
  const shown = collapsible && !showAll ? threads.slice(0, COLLAPSED_THREADS) : threads;
  const projectByKey = new Map(projects.map((project) => [project.key, project]));
  const toggle = (key: string) => {
    const next = new Set(expanded);
    if (!next.delete(key)) next.add(key);
    setExpanded(next);
  };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <h2 className="font-medium text-foreground">
          <T>Threads</T>
        </h2>
        {filter === null ? null : (
          <InlineButton tone="muted" title={gt`Show all projects`} onClick={onClearFilter}>
            <span dir={textDirection(filter.title ?? "")} className="min-w-0 truncate">
              <UsageProjectTitle project={filter} />
            </span>
            <XIcon aria-hidden className="size-3" />
          </InlineButton>
        )}
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-right text-xs whitespace-nowrap text-muted-foreground">
            <th className="w-full py-2 pl-2 text-left font-normal">
              <T>Thread, with its child threads</T>
            </th>
            <th className="py-2 pl-6 font-normal">
              <T>Cost</T>
            </th>
            <th className="hidden py-2 pl-6 font-normal sm:table-cell">
              <T context="column heading, percentage share">Share</T>
            </th>
            <th className="py-2 pr-2 pl-6 font-normal">
              <T>Tokens</T>
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((thread) => {
            const open = expanded.has(thread.key);
            const childCount = thread.children.length;
            const formatted = formatCount(childCount, locale);
            const project = filter === null ? projectByKey.get(thread.projectKey) : undefined;
            return (
              <Fragment key={thread.key}>
                <UsageAmountRow amount={thread.total} metric={metric} pageTotal={pageTotal}>
                  <span className="flex min-w-0 items-center gap-2">
                    <UsageThreadTitle thread={thread} />
                    <span className="flex shrink-0 items-center gap-1">
                      {thread.providers.map((provider) => (
                        <ProviderInstanceIcon
                          key={provider}
                          driverKind={PROVIDER_PRESENTATION[provider].driverKind}
                          displayName={PROVIDER_PRESENTATION[provider].label}
                          iconClassName="size-3.5"
                        />
                      ))}
                    </span>
                  </span>
                  {project || childCount > 0 ? (
                    <span className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                      {project ? (
                        <span dir={textDirection(project.title ?? "")} className="min-w-0 truncate">
                          <UsageProjectTitle project={project} />
                        </span>
                      ) : null}
                      {childCount > 0 ? (
                        <span className="relative z-1 shrink-0">
                          <InlineButton
                            tone="muted"
                            aria-expanded={open}
                            onClick={() => toggle(thread.key)}
                          >
                            {gt`${plural(
                              { count: childCount },
                              {
                                one: part`${{ formatted }} child thread`,
                                other: part`${{ formatted }} child threads`,
                              },
                            )}`}
                            <ChevronDownIcon
                              aria-hidden
                              className={cn("size-3 transition-transform", open && "rotate-180")}
                            />
                          </InlineButton>
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                </UsageAmountRow>
                {open ? (
                  <>
                    {thread.own.totalTokens > 0 ? (
                      <UsageAmountRow
                        nested
                        amount={thread.own}
                        metric={metric}
                        pageTotal={pageTotal}
                      >
                        <T>This thread itself</T>
                      </UsageAmountRow>
                    ) : null}
                    {thread.children.map((child) => (
                      <UsageAmountRow
                        key={child.key}
                        nested
                        amount={child.own}
                        metric={metric}
                        pageTotal={pageTotal}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <UsageThreadTitle thread={child} />
                        </span>
                      </UsageAmountRow>
                    ))}
                  </>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {collapsible ? (
        <div>
          <Button size="xs" variant="ghost-muted" onClick={() => setShowAll(!showAll)}>
            {showAll ? gt`Show less` : gt`Show all ${{ count: threads.length }}`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function UsageAmountRow({
  amount,
  metric,
  pageTotal,
  nested = false,
  children,
}: {
  readonly amount: UsageAmount;
  readonly metric: Metric;
  readonly pageTotal: number;
  readonly nested?: boolean;
  readonly children: React.ReactNode;
}) {
  const locale = useLocale();
  const unpriced = isUnpriced(amount);
  return (
    <tr
      className={cn(
        "relative border-b border-border/50 text-right whitespace-nowrap text-muted-foreground tabular-nums transition-colors hover:bg-muted/50 has-focus-visible:bg-muted/50",
        nested && "text-xs",
      )}
    >
      {/* max-w-0 lets the title shrink to the space the figures leave. */}
      <td className={cn("max-w-0 text-left", nested ? "py-1.5 pl-6" : "py-2.5 pl-2")}>
        {children}
      </td>
      <td className={cn("pl-6", !nested && "text-foreground")}>
        {unpriced ? <T>Unpriced</T> : formatUsd(amount.costUsd, locale)}
      </td>
      <td className="hidden pl-6 sm:table-cell">
        {(metric === "cost" && unpriced) || pageTotal <= 0
          ? ""
          : formatPercent(metricValue(amount, metric) / pageTotal, undefined, locale)}
      </td>
      <td className="pr-2 pl-6">{formatTokens(amount.totalTokens, locale)}</td>
    </tr>
  );
}

function UsageThreadTitle({ thread }: { readonly thread: UsageThreadNode }) {
  const navigate = useNavigate();
  const title = (
    <span dir={textDirection(thread.title)} className="min-w-0 truncate">
      {thread.title}
    </span>
  );
  if (thread.deleted) {
    return (
      <>
        {title}
        <span className="shrink-0 text-xs text-muted-foreground">
          <T>Deleted</T>
        </span>
      </>
    );
  }
  return (
    <button
      type="button"
      onClick={() => {
        const ref = scopeThreadRef(thread.environmentId, thread.threadId);
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(resolveThreadOpenRoute(ref, readThreadShell(ref), false)),
        });
      }}
      className="flex min-w-0 text-left text-foreground outline-none after:absolute after:inset-0"
    >
      {title}
    </button>
  );
}
