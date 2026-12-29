import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type {
  ThreadUsageSummary,
  TurnUsageSummary,
} from "@t3tools/client-runtime/state/turn-usage";
import type { OrchestrationV2ContextBreakdown } from "@t3tools/contracts/orchestrationV2";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { formatCount, formatPercent, formatTokens } from "@t3tools/shared/usageFormat";
import { part, plural, useGT, useMessages } from "gt-react";
import { DatabaseIcon, GaugeIcon } from "lucide-react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import {
  contextWindowLimit,
  contextWindowTone,
  contextWindowUsedPercent,
  formatContextWindowTokens,
} from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { formatContextWindowCompactionMessage } from "./compaction.logic";
import { CONTEXT_ROW_COLOR, CONTEXT_ROW_LABEL } from "./ThreadDetailsUsage";
import { contextBreakdownRows } from "./ThreadDetailsUsage.logic";

export function hasComposerThreadUsageBarContent(
  threadUsage: ThreadUsageSummary | null,
  contextWindow: ContextWindowSnapshot | null,
): boolean {
  if (contextWindow !== null) return true;
  if (threadUsage === null) return false;
  return (
    threadUsage.turns > 0 ||
    threadUsage.steps > 0 ||
    threadUsage.totalTokens > 0 ||
    threadUsage.outputTokensPerSecond !== null
  );
}

/** Settled token consumption for a single assistant turn, rendered beside its timestamp. */
export function TurnTokenUsageBadge({
  usage,
  className,
}: {
  readonly usage: TurnUsageSummary | null | undefined;
  readonly className?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  if (!usage || usage.totalTokens <= 0) return null;
  const duration = usage.durationMs === null ? null : formatDuration(usage.durationMs, m);
  return (
    <SharedTooltipTrigger
      side="top"
      render={
        <span
          data-turn-token-usage=""
          className={cn(
            "inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums select-none",
            className,
          )}
        />
      }
      label={
        <div className="flex max-w-72 flex-col gap-0.5 text-xs tabular-nums">
          <span className="font-medium text-foreground">
            {gt`Turn usage: ${{ tokens: usage.totalTokens.toLocaleString(locale) }} tokens`}
          </span>
          <span className="text-muted-foreground">
            {usage.cacheHitRate !== null && usage.cachedInputTokens > 0
              ? gt`Input: ${{ input: formatTokens(usage.inputTokens, locale) }} (${{ cached: formatTokens(usage.cachedInputTokens, locale) }} cached · ${{ rate: formatPercent(usage.cacheHitRate, 0, locale) }})`
              : gt`Input: ${{ input: formatTokens(usage.inputTokens, locale) }}`}
          </span>
          <span className="text-muted-foreground">
            {gt`Output: ${{ output: formatTokens(usage.outputTokens, locale) }}`}
          </span>
          {usage.outputTokensPerSecond !== null && duration !== null ? (
            <span className="text-muted-foreground">
              {gt`Speed: ${{ speed: formatCount(usage.outputTokensPerSecond, locale) }} tok/s (${{ duration }})`}
            </span>
          ) : duration !== null ? (
            <span className="text-muted-foreground">{gt`Duration: ${{ duration }}`}</span>
          ) : null}
        </div>
      }
    >
      <DatabaseIcon aria-hidden className="size-3 shrink-0" />
      <span>{gt`Usage ${{ tokens: formatTokens(usage.totalTokens, locale) }} tok`}</span>
    </SharedTooltipTrigger>
  );
}

function ContextProgressRing({
  usedPercent,
  tone,
}: {
  readonly usedPercent: number | null;
  readonly tone: ReturnType<typeof contextWindowTone> | null;
}) {
  const clamped = usedPercent === null ? 0 : Math.min(100, Math.max(0, usedPercent));
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0 -rotate-90">
      <circle
        cx="8"
        cy="8"
        r="6.25"
        fill="none"
        strokeWidth="1.75"
        className="stroke-muted-foreground/30 dark:stroke-muted-foreground/25"
      />
      {clamped > 0 ? (
        <circle
          cx="8"
          cy="8"
          r="6.25"
          fill="none"
          strokeWidth="1.75"
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray={`${clamped} 100`}
          className={
            tone === "error"
              ? "stroke-error"
              : tone === "warning"
                ? "stroke-warning"
                : "stroke-foreground/85"
          }
        />
      ) : null}
    </svg>
  );
}

/** Thread-wide turns, steps, speed, total tokens, cache hit rate, and context % under the composer. */
export function ComposerThreadUsageBar({
  threadUsage,
  contextWindow,
  contextBreakdown,
  className,
}: {
  readonly threadUsage: ThreadUsageSummary | null;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly contextBreakdown: OrchestrationV2ContextBreakdown | null;
  readonly className?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();

  if (!hasComposerThreadUsageBarContent(threadUsage, contextWindow)) {
    return null;
  }

  const turns = threadUsage?.turns ?? 0;
  const steps = threadUsage?.steps ?? 0;
  const speed = threadUsage?.outputTokensPerSecond ?? null;
  const showSpeedPill = turns > 0 || steps > 0 || speed !== null;
  const turnsLabel =
    turns > 0
      ? gt`${plural({ count: turns }, { one: "1 turn", other: part`${{ count: turns }} turns` })}`
      : null;
  const stepsLabel =
    steps > 0
      ? gt`${plural({ count: steps }, { one: "1 step", other: part`${{ count: steps }} steps` })}`
      : null;
  const countsText =
    turnsLabel !== null && stepsLabel !== null
      ? gt`${{ turns: turnsLabel }} ${{ steps: stepsLabel }}`
      : (turnsLabel ?? stepsLabel);
  const speedText = speed === null ? null : gt`${{ speed: formatCount(speed, locale) }} tok/s`;
  const speedItemText =
    countsText !== null && speedText !== null
      ? `${countsText} · ${speedText}`
      : (countsText ?? speedText);

  const totalDuration =
    threadUsage?.durationMs != null ? formatDuration(threadUsage.durationMs, m) : null;
  const lastTurn = threadUsage?.lastTurn ?? null;
  const lastTurnDuration =
    lastTurn?.durationMs != null ? formatDuration(lastTurn.durationMs, m) : null;

  const showTokensPill = threadUsage !== null && threadUsage.totalTokens > 0;
  const tokensItemText = showTokensPill
    ? threadUsage.cacheHitRate !== null
      ? gt`${{ tokens: formatTokens(threadUsage.totalTokens, locale) }} tok · Cache hit ${{ rate: formatPercent(threadUsage.cacheHitRate, 0, locale) }}`
      : gt`${{ tokens: formatTokens(threadUsage.totalTokens, locale) }} tok`
    : null;

  const limit = contextWindow === null ? null : contextWindowLimit(contextWindow);
  const usedPercent =
    contextWindow !== null && limit !== null
      ? contextWindowUsedPercent(contextWindow.usedTokens, limit)
      : null;
  const contextTone = usedPercent === null ? null : contextWindowTone(usedPercent);
  const usedTokensText =
    contextWindow === null ? null : formatContextWindowTokens(contextWindow.usedTokens, locale);
  const breakdownRows =
    contextWindow === null
      ? null
      : contextBreakdownRows(contextWindow.usedTokens, limit, contextBreakdown);
  const shareFormat = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 1,
  });

  return (
    <div
      role="group"
      aria-label={gt`Conversation usage`}
      data-composer-thread-usage=""
      className={cn(
        "flex flex-wrap items-center justify-end gap-x-3.5 gap-y-1 px-2 pt-2 text-xs text-muted-foreground tabular-nums select-none group-has-data-[chat-composer-mobile-collapsed=true]/composer-surface:hidden",
        className,
      )}
    >
      {showSpeedPill && speedItemText !== null ? (
        <SharedTooltipTrigger
          side="top"
          render={
            <span
              data-composer-usage-speed=""
              className="inline-flex items-center gap-1.5 whitespace-nowrap"
            />
          }
          label={
            <div className="flex max-w-72 flex-col gap-0.5 text-xs tabular-nums">
              <span className="font-medium text-foreground">{gt`Turns & output speed`}</span>
              {countsText !== null ? (
                <span className="text-muted-foreground">{countsText}</span>
              ) : null}
              {totalDuration !== null ? (
                <span className="text-muted-foreground">
                  {gt`Active time: ${{ duration: totalDuration }}`}
                </span>
              ) : null}
              {speed !== null ? (
                <span className="text-muted-foreground">
                  {gt`Average output speed: ${{ speed: formatCount(speed, locale) }} tok/s`}
                </span>
              ) : null}
              {turns > 1 && lastTurn?.outputTokensPerSecond != null && lastTurnDuration !== null ? (
                <span className="text-muted-foreground">
                  {gt`Last turn: ${{ speed: formatCount(lastTurn.outputTokensPerSecond, locale) }} tok/s (${{ duration: lastTurnDuration }})`}
                </span>
              ) : null}
            </div>
          }
        >
          <GaugeIcon aria-hidden className="size-3.5 shrink-0" />
          <span>{speedItemText}</span>
        </SharedTooltipTrigger>
      ) : null}

      {showTokensPill && threadUsage !== null && tokensItemText !== null ? (
        <SharedTooltipTrigger
          side="top"
          render={
            <span
              data-composer-usage-tokens=""
              className="inline-flex items-center gap-1.5 whitespace-nowrap"
            />
          }
          label={
            <div className="flex max-w-72 flex-col gap-0.5 text-xs tabular-nums">
              <span className="font-medium text-foreground">
                {gt`Total token usage: ${{ tokens: threadUsage.totalTokens.toLocaleString(locale) }} tokens`}
              </span>
              <span className="text-muted-foreground">
                {threadUsage.cacheHitRate !== null
                  ? gt`Input: ${{ input: formatTokens(threadUsage.inputTokens, locale) }} (${{ cached: formatTokens(threadUsage.cachedInputTokens, locale) }} cached · ${{ rate: formatPercent(threadUsage.cacheHitRate, 0, locale) }})`
                  : gt`Input: ${{ input: formatTokens(threadUsage.inputTokens, locale) }}`}
              </span>
              <span className="text-muted-foreground">
                {gt`Output: ${{ output: formatTokens(threadUsage.outputTokens, locale) }}`}
              </span>
              {turns > 1 ? (
                <span className="text-muted-foreground">
                  {gt`Average per turn: ${{ tokens: formatTokens(Math.round(threadUsage.totalTokens / turns), locale) }} tok`}
                </span>
              ) : null}
            </div>
          }
        >
          <DatabaseIcon aria-hidden className="size-3.5 shrink-0" />
          <span>{tokensItemText}</span>
        </SharedTooltipTrigger>
      ) : null}

      {contextWindow !== null && usedTokensText !== null ? (
        <SharedTooltipTrigger
          side="top"
          align="end"
          render={
            <span
              data-composer-usage-context=""
              className={cn(
                "inline-flex items-center gap-1.5 whitespace-nowrap",
                contextTone === "error" && "text-error-foreground",
                contextTone === "warning" && "text-warning-foreground",
              )}
            />
          }
          label={
            <div className="flex max-w-72 flex-col gap-0.5 text-xs tabular-nums">
              <span className="font-medium text-foreground">
                {usedPercent !== null
                  ? gt`Context: ${{ used: usedPercent }}% used`
                  : gt`Context: ${{ usedTokens: usedTokensText }} tokens used`}
              </span>
              {limit !== null ? (
                <span className="text-muted-foreground">
                  {gt`${{ used: contextWindow.usedTokens.toLocaleString(locale) }} of ${{ max: limit.toLocaleString(locale) }} tokens`}
                </span>
              ) : null}
              {contextWindow.inputTokens != null ? (
                <span className="text-muted-foreground">
                  {contextWindow.cachedInputTokens != null && contextWindow.cachedInputTokens > 0
                    ? gt`Input: ${{ tokens: contextWindow.inputTokens.toLocaleString(locale) }}, ${{ cached: contextWindow.cachedInputTokens.toLocaleString(locale) }} cached`
                    : gt`Input: ${{ tokens: contextWindow.inputTokens.toLocaleString(locale) }}`}
                </span>
              ) : null}
              {contextWindow.outputTokens != null ? (
                <span className="text-muted-foreground">
                  {gt`Output: ${{ tokens: contextWindow.outputTokens.toLocaleString(locale) }}`}
                </span>
              ) : null}
              {contextWindow.autoCompactThreshold != null &&
              contextWindow.autoCompactThreshold > 0 ? (
                <span className="text-muted-foreground">
                  {formatContextWindowCompactionMessage(
                    contextWindow.autoCompactThreshold,
                    m,
                    locale,
                  )}
                </span>
              ) : null}
              {breakdownRows !== null ? (
                <dl className="mt-1 grid grid-cols-[minmax(0,1fr)_auto_2.75rem] items-center gap-x-2 gap-y-0.5 border-t border-border/50 pt-1">
                  {breakdownRows.map((row) => (
                    <div key={row.id} className="col-span-3 grid grid-cols-subgrid items-center">
                      <dt className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                        <span
                          aria-hidden
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            CONTEXT_ROW_COLOR[row.id],
                          )}
                        />
                        <span className="truncate">{m(CONTEXT_ROW_LABEL[row.id])}</span>
                      </dt>
                      <dd className="text-end font-medium text-foreground/85">
                        {formatContextWindowTokens(row.tokens, locale)}
                      </dd>
                      <dd className="text-end text-muted-foreground">
                        {shareFormat.format(row.share)}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </div>
          }
        >
          <ContextProgressRing usedPercent={usedPercent} tone={contextTone} />
          <span>{usedPercent !== null ? `${usedPercent}%` : `${usedTokensText} tok`}</span>
        </SharedTooltipTrigger>
      ) : null}
    </div>
  );
}
