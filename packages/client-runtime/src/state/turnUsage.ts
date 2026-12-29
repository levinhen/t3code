import type { NodeId, ProviderTurnId, RunAttemptId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ExecutionNode, OrchestrationV2ProviderTurn, OrchestrationV2Run, OrchestrationV2RunAttempt } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

type UsageTurn = Pick<
  OrchestrationV2ProviderTurn,
  "providerThreadId" | "startedAt" | "completedAt" | "turnTokenUsage"
>;

export type ProjectedUsageTurn = Pick<
  OrchestrationV2ProviderTurn,
  | "id"
  | "providerThreadId"
  | "nodeId"
  | "runAttemptId"
  | "startedAt"
  | "completedAt"
  | "promptDropped"
  | "tokenUsage"
  | "turnTokenUsage"
>;

export interface UsageProjection {
  readonly thread?:
    | { readonly activeProviderThreadId: OrchestrationV2ProviderTurn["providerThreadId"] | null }
    | undefined;
  readonly runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "id" | "status" | "startedAt" | "completedAt"> & {
      readonly restartContinuationOfRunId?: RunId | undefined;
    }
  >;
  readonly attempts: ReadonlyArray<Pick<OrchestrationV2RunAttempt, "id" | "runId">>;
  readonly nodes?: ReadonlyArray<Pick<OrchestrationV2ExecutionNode, "id" | "runId">> | undefined;
  readonly providerTurns: ReadonlyArray<ProjectedUsageTurn>;
}

export interface UsageVisibleTurnItem {
  readonly sourceThreadId?: ThreadId | undefined;
  readonly item: {
    readonly type: string;
    readonly runId: RunId | null;
    readonly deferredWork?: { readonly itemCount: number } | undefined;
  };
}

export interface TurnUsageSummary {
  /** Includes cache reads and writes. */
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly cacheHitRate: number | null;
  readonly durationMs: number | null;
  readonly outputTokensPerSecond: number | null;
}

export interface ThreadUsageSummary extends TurnUsageSummary {
  readonly turns: number;
  readonly steps: number;
  readonly lastTurn: TurnUsageSummary | null;
}

// Shorter turns give a speed dominated by clock rounding.
const MIN_SPEED_DURATION_MS = 1_000;

const STEP_ITEM_TYPES: ReadonlySet<string> = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "dynamic_tool",
  "web_search",
  "subagent",
]);

const EMPTY_RUN_USAGE_MAP: ReadonlyMap<RunId, TurnUsageSummary> = new Map();

/**
 * The newest completed turn on the active provider thread whose provider reported complete
 * main-agent usage. Returns the turn itself so callers can memoize on its identity.
 */
export function latestUsageTurn<Turn extends UsageTurn>(
  turns: ReadonlyArray<Turn>,
  activeProviderThreadId: OrchestrationV2ProviderTurn["providerThreadId"] | null,
): Turn | null {
  let latest: Turn | null = null;
  let latestAtMs = Number.NEGATIVE_INFINITY;
  for (const turn of turns) {
    if (summarizeTurnUsage(turn) === null || turn.completedAt === null) continue;
    if (activeProviderThreadId !== null && turn.providerThreadId !== activeProviderThreadId) {
      continue;
    }
    const atMs = DateTime.toEpochMillis(turn.completedAt);
    if (atMs >= latestAtMs) {
      latest = turn;
      latestAtMs = atMs;
    }
  }
  return latest;
}

/** Speed divides output by the turn's wall time, which includes tool calls and waits. */
export function summarizeTurnUsage(turn: UsageTurn): TurnUsageSummary | null {
  const usage = turn.turnTokenUsage;
  if (usage?.usageStatus !== "complete" || usage.localCommand === true) return null;
  const { inputTokens, outputTokens } = usage;
  const totalTokens = inputTokens + outputTokens;
  if (totalTokens === 0) return null;
  const cachedInputTokens = usage.cachedInputTokens ?? 0;
  const durationMs =
    turn.startedAt === null || turn.completedAt === null
      ? null
      : Math.max(
          0,
          DateTime.toEpochMillis(turn.completedAt) - DateTime.toEpochMillis(turn.startedAt),
        );
  return {
    inputTokens,
    cachedInputTokens,
    outputTokens,
    totalTokens,
    cacheHitRate: inputTokens === 0 ? null : cachedInputTokens / inputTokens,
    durationMs,
    outputTokensPerSecond:
      durationMs === null || durationMs < MIN_SPEED_DURATION_MS
        ? null
        : outputTokens / (durationMs / 1_000),
  };
}

interface UsageAccumulator {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  timedOutputTokens: number;
  timedDurationMs: number;
  hasTimedTurn: boolean;
}

function createAccumulator(): UsageAccumulator {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    timedOutputTokens: 0,
    timedDurationMs: 0,
    hasTimedTurn: false,
  };
}

function extractSettledTurnCounts(turn: ProjectedUsageTurn): {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
} | null {
  if (turn.promptDropped === true || turn.completedAt === null) return null;
  const usage = turn.turnTokenUsage;
  if (usage !== undefined) {
    if (usage.localCommand === true) return null;
    if (usage.usageStatus === "complete") {
      if (usage.inputTokens + usage.outputTokens === 0) return null;
      return {
        inputTokens: usage.inputTokens,
        cachedInputTokens: Math.min(usage.inputTokens, usage.cachedInputTokens ?? 0),
        outputTokens: usage.outputTokens,
      };
    }
    if (usage.usageStatus === "partial") {
      const inputTokens = usage.inputTokens ?? 0;
      const outputTokens = usage.outputTokens ?? 0;
      if (inputTokens + outputTokens === 0) return null;
      return {
        inputTokens,
        cachedInputTokens: Math.min(inputTokens, usage.cachedInputTokens ?? 0),
        outputTokens,
      };
    }
    return null;
  }
  const legacy = turn.tokenUsage;
  if (
    legacy === undefined ||
    (legacy.inputTokens === undefined && legacy.outputTokens === undefined)
  ) {
    return null;
  }
  const inputTokens = legacy.inputTokens ?? 0;
  const outputTokens = legacy.outputTokens ?? 0;
  if (inputTokens + outputTokens === 0) return null;
  return {
    inputTokens,
    cachedInputTokens: Math.min(inputTokens, legacy.cachedInputTokens ?? 0),
    outputTokens,
  };
}

function recordTurnIntoAccumulator(
  accumulator: UsageAccumulator,
  turn: ProjectedUsageTurn,
): boolean {
  const counts = extractSettledTurnCounts(turn);
  if (counts === null) return false;
  accumulator.inputTokens += counts.inputTokens;
  accumulator.cachedInputTokens += counts.cachedInputTokens;
  accumulator.outputTokens += counts.outputTokens;
  if (turn.startedAt !== null && turn.completedAt !== null) {
    const durationMs = Math.max(
      0,
      DateTime.toEpochMillis(turn.completedAt) - DateTime.toEpochMillis(turn.startedAt),
    );
    accumulator.timedDurationMs += durationMs;
    accumulator.timedOutputTokens += counts.outputTokens;
    accumulator.hasTimedTurn = true;
  }
  return true;
}

function finalizeAccumulator(accumulator: UsageAccumulator): TurnUsageSummary | null {
  const totalTokens = accumulator.inputTokens + accumulator.outputTokens;
  if (totalTokens === 0) return null;
  const durationMs = accumulator.hasTimedTurn ? accumulator.timedDurationMs : null;
  return {
    inputTokens: accumulator.inputTokens,
    cachedInputTokens: accumulator.cachedInputTokens,
    outputTokens: accumulator.outputTokens,
    totalTokens,
    cacheHitRate:
      accumulator.inputTokens === 0
        ? null
        : accumulator.cachedInputTokens / accumulator.inputTokens,
    durationMs,
    outputTokensPerSecond:
      durationMs === null ||
      durationMs < MIN_SPEED_DURATION_MS ||
      accumulator.timedOutputTokens <= 0
        ? null
        : accumulator.timedOutputTokens / (durationMs / 1_000),
  };
}

function resolveKeptRunningCanonicalMap(
  runs: UsageProjection["runs"],
  rolledBackRunIds: ReadonlySet<RunId>,
  visibleTurnItems: ReadonlyArray<UsageVisibleTurnItem> | null | undefined,
): ReadonlyMap<RunId, RunId> {
  if (!visibleTurnItems || visibleTurnItems.length === 0) return new Map();
  const runById = new Map(runs.map((run) => [run.id, run]));
  const nextByPrev = new Map<RunId, RunId>();
  for (let i = 0; i < visibleTurnItems.length; i += 1) {
    const row = visibleTurnItems[i]!;
    if (
      row.item.type !== "notification" ||
      !("keptRunning" in row.item) ||
      row.item.keptRunning !== true ||
      row.item.runId === null ||
      rolledBackRunIds.has(row.item.runId)
    ) {
      continue;
    }
    const nextRunId = row.item.runId;
    const restartPrev = runById.get(nextRunId)?.restartContinuationOfRunId;
    if (
      restartPrev !== undefined &&
      restartPrev !== nextRunId &&
      !rolledBackRunIds.has(restartPrev)
    ) {
      nextByPrev.set(restartPrev, nextRunId);
    }
    for (let j = i - 1; j >= 0; j -= 1) {
      const candidate = visibleTurnItems[j]!;
      if (candidate.item.type === "checkpoint" || candidate.item.type === "system_notice") {
        continue;
      }
      if (
        candidate.item.type === "assistant_message" &&
        candidate.item.runId !== null &&
        candidate.item.runId !== nextRunId &&
        !rolledBackRunIds.has(candidate.item.runId) &&
        candidate.sourceThreadId === row.sourceThreadId
      ) {
        nextByPrev.set(candidate.item.runId, nextRunId);
      }
      break;
    }
  }
  if (nextByPrev.size === 0) return nextByPrev;
  const canonical = new Map<RunId, RunId>();
  for (const startId of nextByPrev.keys()) {
    let target = startId;
    const visited = new Set<RunId>([startId]);
    while (nextByPrev.has(target)) {
      const next = nextByPrev.get(target)!;
      if (visited.has(next)) break;
      visited.add(next);
      target = next;
    }
    if (target !== startId) canonical.set(startId, target);
  }
  return canonical;
}

function deriveUsageCore(
  projection: UsageProjection | null | undefined,
  visibleTurnItems?: ReadonlyArray<UsageVisibleTurnItem> | null,
): {
  readonly runUsageMap: ReadonlyMap<RunId, TurnUsageSummary>;
  readonly threadSummary: ThreadUsageSummary | null;
} {
  if (!projection) {
    return { runUsageMap: EMPTY_RUN_USAGE_MAP, threadSummary: null };
  }
  const rolledBackRunIds = new Set<RunId>();
  for (const run of projection.runs) {
    if (run.status === "rolled_back") rolledBackRunIds.add(run.id);
  }
  const canonicalRunByRunId = resolveKeptRunningCanonicalMap(
    projection.runs,
    rolledBackRunIds,
    visibleTurnItems,
  );
  const canonicalOf = (runId: RunId): RunId => canonicalRunByRunId.get(runId) ?? runId;

  const runIdByAttemptId = new Map<RunAttemptId, RunId>();
  for (const attempt of projection.attempts) {
    if (!rolledBackRunIds.has(attempt.runId)) {
      runIdByAttemptId.set(attempt.id, attempt.runId);
    }
  }
  const runIdByNodeId = new Map<NodeId, RunId>();
  if (projection.nodes) {
    for (const node of projection.nodes) {
      if (node.runId !== null && !rolledBackRunIds.has(node.runId)) {
        runIdByNodeId.set(node.id, node.runId);
      }
    }
  }

  const runAccumulators = new Map<RunId, UsageAccumulator>();
  const threadAccumulator = createAccumulator();
  const seenTurnIds = new Set<ProviderTurnId>();
  const localCommandOnlyRuns = new Map<RunId, boolean>();
  const eligibleTurns: ProjectedUsageTurn[] = [];

  for (const turn of projection.providerTurns) {
    if (seenTurnIds.has(turn.id)) continue;
    seenTurnIds.add(turn.id);
    if (turn.promptDropped === true) continue;
    const rawRunId =
      (turn.runAttemptId === null ? undefined : runIdByAttemptId.get(turn.runAttemptId)) ??
      runIdByNodeId.get(turn.nodeId);
    if (rawRunId === undefined || rolledBackRunIds.has(rawRunId)) continue;
    const runId = canonicalOf(rawRunId);
    if (rolledBackRunIds.has(runId)) continue;
    eligibleTurns.push(turn);

    const isLocalCommand = turn.turnTokenUsage?.localCommand === true;
    localCommandOnlyRuns.set(runId, (localCommandOnlyRuns.get(runId) ?? true) && isLocalCommand);

    let runAcc = runAccumulators.get(runId);
    if (runAcc === undefined) {
      runAcc = createAccumulator();
      runAccumulators.set(runId, runAcc);
    }
    if (recordTurnIntoAccumulator(runAcc, turn)) {
      recordTurnIntoAccumulator(threadAccumulator, turn);
    }
  }

  const runUsageMap = new Map<RunId, TurnUsageSummary>();
  for (const [runId, acc] of runAccumulators) {
    const summary = finalizeAccumulator(acc);
    if (summary !== null) runUsageMap.set(runId, summary);
  }

  let steps = 0;
  const runsWithVisibleSteps = new Set<RunId>();
  if (visibleTurnItems) {
    for (const { item } of visibleTurnItems) {
      if (item.runId !== null && rolledBackRunIds.has(item.runId)) continue;
      let itemSteps = STEP_ITEM_TYPES.has(item.type) ? 1 : 0;
      itemSteps += item.deferredWork?.itemCount ?? 0;
      if (itemSteps > 0) {
        steps += itemSteps;
        if (item.runId !== null) runsWithVisibleSteps.add(canonicalOf(item.runId));
      }
    }
  }

  const countedRuns = new Set<RunId>();
  for (const run of projection.runs) {
    if (
      run.status === "rolled_back" ||
      run.status === "queued" ||
      (run.status === "cancelled" && run.startedAt === null)
    ) {
      continue;
    }
    const canonicalId = canonicalOf(run.id);
    if (rolledBackRunIds.has(canonicalId)) continue;
    if (localCommandOnlyRuns.get(canonicalId) === true && !runsWithVisibleSteps.has(canonicalId)) {
      continue;
    }
    if (
      run.startedAt !== null ||
      run.completedAt !== null ||
      runUsageMap.has(canonicalId) ||
      runsWithVisibleSteps.has(canonicalId)
    ) {
      countedRuns.add(canonicalId);
    }
  }
  for (const runId of runUsageMap.keys()) countedRuns.add(runId);
  for (const runId of runsWithVisibleSteps) countedRuns.add(runId);

  const finalizedThread = finalizeAccumulator(threadAccumulator);
  const turns = countedRuns.size;
  if (turns === 0 && steps === 0 && finalizedThread === null) {
    return { runUsageMap, threadSummary: null };
  }

  const latestTurn = latestUsageTurn(
    eligibleTurns,
    projection.thread?.activeProviderThreadId ?? null,
  );
  const lastTurn = latestTurn === null ? null : summarizeTurnUsage(latestTurn);

  return {
    runUsageMap,
    threadSummary: {
      turns,
      steps,
      inputTokens: finalizedThread?.inputTokens ?? 0,
      cachedInputTokens: finalizedThread?.cachedInputTokens ?? 0,
      outputTokens: finalizedThread?.outputTokens ?? 0,
      totalTokens: finalizedThread?.totalTokens ?? 0,
      cacheHitRate: finalizedThread?.cacheHitRate ?? null,
      durationMs: finalizedThread?.durationMs ?? null,
      outputTokensPerSecond: finalizedThread?.outputTokensPerSecond ?? null,
      lastTurn,
    },
  };
}

/** Single-pass derivation of both per-run usage and the thread-wide usage summary. */
export function deriveThreadAndRunUsage(
  projection: UsageProjection | null | undefined,
  visibleTurnItems?: ReadonlyArray<UsageVisibleTurnItem> | null,
): {
  readonly runUsageMap: ReadonlyMap<RunId, TurnUsageSummary>;
  readonly threadSummary: ThreadUsageSummary | null;
} {
  return deriveUsageCore(projection, visibleTurnItems);
}

/** Settled token usage keyed by canonical `RunId` (joining hot-swap `keptRunning` continuations). */
export function deriveRunTurnUsageMap(
  projection: UsageProjection | null | undefined,
  visibleTurnItems?: ReadonlyArray<UsageVisibleTurnItem> | null,
): ReadonlyMap<RunId, TurnUsageSummary> {
  return deriveUsageCore(projection, visibleTurnItems).runUsageMap;
}

/** Thread-wide turn count, tool step count, cumulative tokens, cache hit rate, and output speed. */
export function deriveThreadUsageSummary(
  projection: UsageProjection | null | undefined,
  visibleTurnItems?: ReadonlyArray<UsageVisibleTurnItem> | null,
): ThreadUsageSummary | null {
  return deriveUsageCore(projection, visibleTurnItems).threadSummary;
}
