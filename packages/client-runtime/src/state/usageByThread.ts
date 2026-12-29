import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { UsageProviderKind, UsageThread } from "@t3tools/contracts/usage";

import type { EnvironmentUsageStatus } from "./usageSelection.ts";

export interface UsageAmount {
  readonly costUsd: number;
  readonly totalTokens: number;
  /** Tokens without a known rate, which `costUsd` leaves out. */
  readonly unpricedTokens: number;
}

export interface UsageThreadNode {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly deleted: boolean;
  /** What this thread used itself. */
  readonly own: UsageAmount;
}

export interface UsageThreadRow extends UsageThreadNode {
  readonly projectKey: string;
  /** This thread and everything nested under it, however deep. */
  readonly total: UsageAmount;
  /** Providers behind `total`, largest first. */
  readonly providers: readonly UsageProviderKind[];
  /** Every thread nested under it that used tokens, largest first. */
  readonly children: readonly UsageThreadNode[];
}

export interface UsageProjectRow {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly projectId: ProjectId;
  /** Null when the server no longer knows the project. */
  readonly title: string | null;
  readonly total: UsageAmount;
}

export interface ProjectThreadUsage {
  readonly projects: readonly UsageProjectRow[];
  readonly threads: readonly UsageThreadRow[];
  readonly total: UsageAmount;
}

const NO_USAGE: UsageAmount = { costUsd: 0, totalTokens: 0, unpricedTokens: 0 };

const addUsage = (a: UsageAmount, b: UsageAmount): UsageAmount => ({
  costUsd: a.costUsd + b.costUsd,
  totalTokens: a.totalTokens + b.totalTokens,
  unpricedTokens: a.unpricedTokens + b.unpricedTokens,
});

const scopedKey = (environmentId: EnvironmentId, id: string) => JSON.stringify([environmentId, id]);

interface Entry {
  readonly thread: UsageThread;
  readonly environmentId: EnvironmentId;
  readonly parentKey: string | null;
}

function rootKeyOf(key: string, entries: ReadonlyMap<string, Entry>): string {
  const visited = new Set<string>();
  let current = key;
  for (;;) {
    visited.add(current);
    const parentKey = entries.get(current)?.parentKey ?? null;
    if (parentKey === null || !entries.has(parentKey)) return current;
    // A loop has no top, so every thread in it stands alone.
    if (visited.has(parentKey)) return key;
    current = parentKey;
  }
}

/**
 * Adds each environment's thread usage up to the threads the sidebar lists at the top, and those to
 * their projects. Null when no environment split its usage, such as servers that predate it.
 */
export function projectThreadUsage(
  environments: readonly Pick<EnvironmentUsageStatus, "environmentId" | "label" | "summary">[],
  hiddenProviders: ReadonlySet<UsageProviderKind>,
  metric: "tokens" | "cost",
): ProjectThreadUsage | null {
  const entries = new Map<string, Entry>();
  const labels = new Map<EnvironmentId, string>();
  const projectTitles = new Map<string, string>();
  // A copied database lists the same threads, whose transcripts the page also counts only once.
  const claimed = new Set<ThreadId>();
  let answered = false;
  for (const { environmentId, label, summary } of environments) {
    if (summary?.byThread === undefined) continue;
    answered = true;
    labels.set(environmentId, label);
    for (const { projectId, title } of summary.byThread.projects) {
      projectTitles.set(scopedKey(environmentId, projectId), title);
    }
    for (const thread of summary.byThread.threads) {
      if (claimed.has(thread.threadId)) continue;
      claimed.add(thread.threadId);
      entries.set(scopedKey(environmentId, thread.threadId), {
        thread,
        environmentId,
        parentKey:
          thread.parentThreadId === undefined
            ? null
            : scopedKey(thread.parentEnvironmentId ?? environmentId, thread.parentThreadId),
      });
    }
  }
  if (!answered) return null;

  const valueOf = (amount: UsageAmount) =>
    metric === "tokens" ? amount.totalTokens : amount.costUsd;
  const largestFirst = (a: UsageAmount, b: UsageAmount) =>
    valueOf(b) - valueOf(a) || b.totalTokens - a.totalTokens;

  const groups = new Map<
    string,
    {
      total: UsageAmount;
      children: UsageThreadNode[];
      providers: Map<UsageProviderKind, UsageAmount>;
    }
  >();
  const nodeOf = (key: string, { thread, environmentId }: Entry, own: UsageAmount) => ({
    key,
    environmentId,
    threadId: thread.threadId,
    title: thread.title,
    deleted: thread.deleted === true,
    own,
  });
  const ownUsage = new Map<string, UsageAmount>();
  for (const [key, entry] of entries) {
    const shares = entry.thread.usage.filter(({ provider }) => !hiddenProviders.has(provider));
    if (shares.length === 0) continue;
    const rootKey = rootKeyOf(key, entries);
    let group = groups.get(rootKey);
    if (group === undefined) {
      group = { total: NO_USAGE, children: [], providers: new Map() };
      groups.set(rootKey, group);
    }
    let own = NO_USAGE;
    for (const { provider, costUsd, totalTokens, unpricedTokens = 0 } of shares) {
      const share = { costUsd, totalTokens, unpricedTokens };
      own = addUsage(own, share);
      group.providers.set(provider, addUsage(group.providers.get(provider) ?? NO_USAGE, share));
    }
    ownUsage.set(key, own);
    group.total = addUsage(group.total, own);
    if (key !== rootKey) group.children.push(nodeOf(key, entry, own));
  }

  const threads: UsageThreadRow[] = [];
  const projects = new Map<string, UsageProjectRow>();
  let total = NO_USAGE;
  for (const [key, group] of groups) {
    const entry = entries.get(key)!;
    const { environmentId } = entry;
    const { projectId } = entry.thread;
    const projectKey = scopedKey(environmentId, projectId);
    threads.push({
      ...nodeOf(key, entry, ownUsage.get(key) ?? NO_USAGE),
      projectKey,
      total: group.total,
      providers: [...group.providers]
        .sort(([, a], [, b]) => largestFirst(a, b))
        .map(([provider]) => provider),
      children: group.children.sort((a, b) => largestFirst(a.own, b.own)),
    });
    projects.set(projectKey, {
      key: projectKey,
      environmentId,
      environmentLabel: labels.get(environmentId) ?? "",
      projectId,
      title: projectTitles.get(projectKey) ?? null,
      total: addUsage(projects.get(projectKey)?.total ?? NO_USAGE, group.total),
    });
    total = addUsage(total, group.total);
  }
  return {
    projects: [...projects.values()].sort((a, b) => largestFirst(a.total, b.total)),
    threads: threads.sort((a, b) => largestFirst(a.total, b.total)),
    total,
  };
}
