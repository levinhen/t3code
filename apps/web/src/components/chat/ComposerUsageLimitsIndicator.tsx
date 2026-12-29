import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow, UsageLimitSourceSnapshots } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
  tightestThreadLimit,
} from "@t3tools/client-runtime/state/thread-usage-limits";
import {
  type LimitPace,
  type LimitPoolWindow,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
} from "@t3tools/shared/usageLimits";
import { formatDuration, formatResetsIn, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { type LimitProjection, type PaceRhythm, projectLimit } from "@t3tools/shared/usagePace";
import { Link } from "@tanstack/react-router";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import { GaugeIcon } from "lucide-react";
import { Fragment, memo } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { recordBehavior } from "../../state/behaviorLog";
import { formatRelativeElapsed } from "@t3tools/client-runtime/relative-time";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";
import { limitTone, type UsageTone } from "./ThreadDetailsUsage";
import { nextPoolReset, poolSources } from "./ThreadDetailsUsage.logic";
import { useLimitRhythm } from "./useLimitRhythm";

const PACE_LABEL: Record<LimitPace, string> = {
  ahead: msg("Ahead of pace"),
  on: msg("On pace"),
  under: msg("Under pace"),
};

/** The room left in the selected provider's tightest limit; hovering it shows every limit in full. */
export const ComposerUsageLimitsIndicator = memo(function ComposerUsageLimitsIndicator({
  environmentId,
  providerInstanceId,
  model,
  providers,
  sources,
}: {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
}) {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const tightest = tightestThreadLimit(providerInstanceId, model, providers, sources, now);
  if (tightest === null) return null;
  const { label, left } = tightest;
  const tone = limitTone(left);
  return (
    <Popover
      onOpenChange={(open, { reason }) => {
        if (open) recordBehavior("usage_limits_card.opened", { environmentId, data: { reason } });
      }}
    >
      <PopoverTrigger
        openOnHover
        render={
          <ComposerControl
            size="xs"
            data-composer-usage-limits={left}
            aria-label={gt`Usage limits: ${{ label }} ${{ left }}% left`}
          />
        }
      >
        <ComposerControlIcon icon={GaugeIcon} size="xs" />
        <span
          data-composer-control-label
          className={cn(
            "tabular-nums",
            tone === "error" && "text-destructive-foreground",
            tone === "warning" && "text-warning-foreground",
          )}
        >
          {left}%
        </span>
      </PopoverTrigger>
      <PopoverPopup side="top" align="end" width="lg" padding="none">
        <UsageLimitsCard
          environmentId={environmentId}
          providerInstanceId={providerInstanceId}
          model={model}
          providers={providers}
          sources={sources}
          now={now}
        />
      </PopoverPopup>
    </Popover>
  );
});

interface LimitDetail {
  readonly term: string;
  readonly value: string;
  readonly warn?: boolean;
}

function UsageLimitsCard({
  environmentId,
  providerInstanceId,
  model,
  providers,
  sources,
  now,
}: {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const rhythm = useLimitRhythm(environmentId);
  const resolved = resolveThreadDetailsLimits(
    providerInstanceId,
    model,
    providers,
    sources,
    now,
    rhythm,
  );
  const quotas = resolveThreadHttpQuotas(providerInstanceId, sources);
  const instance =
    resolved?.kind === "instance" && limitsNotice(resolved.limits) === null
      ? resolved.limits
      : null;
  const readings =
    resolved?.kind === "pool"
      ? resolved.windows.flatMap((window) =>
          window.members.map((member) => Date.parse(member.account.limits.checkedAt)),
        )
      : instance
        ? [Date.parse(instance.checkedAt)]
        : [];
  const oldestReading = readings.length > 0 ? Math.min(...readings) : Number.NaN;
  const credits = instance?.resetCredits?.availableCount ?? 0;
  // A pool's members reset apart, so only a single-account pool has one rate to carry forward.
  const forecastable = [
    ...(resolved?.kind === "pool"
      ? resolved.windows.flatMap((window) =>
          window.members.length === 1 ? [window.members[0]!.window] : [],
        )
      : (instance?.windows ?? [])),
    ...quotas.map((quota) => quota.window),
  ];
  const forecasts = new Map(
    forecastable.map((window) => [window, projectLimit(window, now, rhythm)]),
  );
  const forecast = (window: ServerProviderUsageWindow) => forecasts.get(window) ?? null;
  return (
    <div className="flex flex-col gap-3 py-3 text-xs" data-composer-usage-limits-card>
      <div className="flex items-baseline justify-between gap-3 px-3">
        <span className="font-medium text-foreground">{gt`Usage limits`}</span>
        {Number.isFinite(oldestReading) ? (
          <span className="text-muted-foreground">
            {gt`Updated ${{ ago: formatRelativeElapsed(Math.max(0, now - oldestReading), m).label }}`}
          </span>
        ) : null}
      </div>
      {resolved?.kind === "pool"
        ? resolved.windows.map((window) => (
            <PoolWindowBlock
              key={window.id}
              window={window}
              now={now}
              projection={window.members.length === 1 ? forecast(window.members[0]!.window) : null}
            />
          ))
        : instance?.windows.map((window) => (
            <WindowBlock
              key={window.id}
              window={window}
              now={now}
              rhythm={rhythm}
              projection={forecast(window)}
            />
          ))}
      {quotas.map(({ key, accountLabel, window }) => (
        <WindowBlock
          key={key}
          window={window}
          now={now}
          rhythm={rhythm}
          projection={forecast(window)}
          account={accountLabel}
        />
      ))}
      {rhythm && [...forecasts.values()].some(Boolean) ? (
        <p className="px-3 text-muted-foreground">
          {gt`Pace and forecasts follow the hours you usually work, learned from the last 8 weeks.`}
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-3 border-t border-border/60 px-3 pt-2.5">
        <span className="text-muted-foreground">
          {credits > 0
            ? gt`${plural(
                { count: credits },
                {
                  one: part`${{ count: credits }} reset credit banked`,
                  other: part`${{ count: credits }} reset credits banked`,
                },
              )}`
            : null}
        </span>
        <Link
          to="/usage"
          className="shrink-0 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:underline"
        >
          {gt`Open usage`}
        </Link>
      </div>
    </div>
  );
}

function WindowBlock({
  window,
  now,
  rhythm,
  projection,
  account,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly now: number;
  readonly rhythm: PaceRhythm | null;
  readonly projection: LimitProjection | null;
  readonly account?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const left = remainingPercent(window);
  const pace = paceOf(window, now, rhythm);
  const evenLeft = paceRemainingPercent(window, now, rhythm);
  const reset = useResetDetail(window, now);
  const forecast = useForecastDetail(projection, now);
  const details: LimitDetail[] = [];
  if (account) details.push({ term: gt`Account`, value: account });
  if (pace && evenLeft !== null) {
    details.push({
      term: gt({ context: "usage limit pace row label" })`Pace`,
      value: `${m(PACE_LABEL[pace])} · ${gt`${{ evenLeft }}% left would be on pace`}`,
    });
  }
  if (forecast) details.push(forecast);
  if (reset) details.push(reset);
  return <LimitBlock label={window.label} left={left} tick={evenLeft} details={details} />;
}

function PoolWindowBlock({
  window,
  now,
  projection,
}: {
  readonly window: LimitPoolWindow;
  readonly now: number;
  readonly projection: LimitProjection | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const accounts = window.members.length;
  const next = nextPoolReset(window, now);
  const reset = useResetDetail(next?.member.window ?? null, now);
  const forecast = useForecastDetail(projection, now);
  const from = poolSources(window);
  const sourceLabels = [...from.hubs, ...(from.signedIn ? [gt`Signed-in accounts`] : [])];
  const details: LimitDetail[] = [];
  if (accounts > 1) details.push({ term: gt`Accounts`, value: String(accounts) });
  if (window.pace && window.paceRemainingPercent !== null) {
    details.push({
      term: gt({ context: "usage limit pace row label" })`Pace`,
      value: `${m(PACE_LABEL[window.pace])} · ${gt`${{ evenLeft: window.paceRemainingPercent }}% left would be on pace`}`,
    });
  }
  if (forecast) details.push(forecast);
  const resetsAt = next?.member.window.resetsAt;
  if (accounts > 1 && next && resetsAt) {
    details.push({
      term: gt({ context: "when part of a pooled usage limit comes back" })`Next refill`,
      value: gt`+${{ percent: next.restoresPercent }}% in ${{ duration: formatDuration(next.at - now, m) }} · ${{ time: formatUpcomingTimestamp(resetsAt, timestampFormat, now, undefined, m) }}`,
    });
  } else if (reset) {
    details.push(reset);
  }
  if (sourceLabels.length > 0) {
    details.push({
      term: gt({ context: "signed in through a source" })`Via`,
      value: sourceLabels.join(", "),
    });
  }
  return (
    <LimitBlock
      label={window.label}
      left={window.remainingPercent}
      tick={window.paceRemainingPercent}
      details={details}
    />
  );
}

function useResetDetail(window: ServerProviderUsageWindow | null, now: number): LimitDetail | null {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  if (!window?.resetsAt) return null;
  const resetsIn = formatResetsIn(window, now, m, "in");
  const at = formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m);
  return {
    term: gt({ context: "when the usage window resets" })`Resets`,
    value: resetsIn ? `${at} · ${resetsIn}` : at,
  };
}

function useForecastDetail(projection: LimitProjection | null, now: number): LimitDetail | null {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  if (projection === null) return null;
  const term = gt({ context: "projected usage at the current pace" })`Forecast`;
  if (projection.kind === "atReset") {
    return { term, value: gt`About ${{ percent: projection.usedPercent }}% used by reset` };
  }
  return {
    term,
    value: gt`Runs out in ${{ duration: formatDuration(projection.at - now, m) }} · ${{ time: formatUpcomingTimestamp(new Date(projection.at).toISOString(), timestampFormat, now, undefined, m) }}`,
    warn: true,
  };
}

function LimitBlock({
  label,
  left,
  tick,
  details,
}: {
  readonly label: string;
  readonly left: number;
  /** Even pace on the bar, from 0 to 100. */
  readonly tick: number | null;
  readonly details: readonly LimitDetail[];
}) {
  const gt = useGT();
  const tone = limitTone(left);
  return (
    <section className="flex flex-col gap-1.5 px-3" aria-label={label}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="truncate font-medium text-foreground">{label}</span>
        <span className={cn("shrink-0 font-medium tabular-nums", toneText(tone))}>
          {gt`${{ left }}% left`}
        </span>
      </div>
      <span className="relative h-1 rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20">
        {left > 0 ? (
          <span
            className={cn(
              "absolute inset-y-0 left-0 rounded-full",
              tone === "error"
                ? "bg-error"
                : tone === "warning"
                  ? "bg-warning"
                  : "bg-foreground/80",
            )}
            style={{ width: `max(${left}%, 6px)` }}
          />
        ) : null}
        {tick !== null ? (
          <span
            aria-hidden
            className="absolute -top-[3px] h-2.5 w-px -translate-x-1/2 bg-foreground/75"
            style={{ left: `clamp(0.5px, ${tick}%, calc(100% - 0.5px))` }}
          />
        ) : null}
      </span>
      {details.length > 0 ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
          {details.map((detail) => (
            <Fragment key={detail.term}>
              <dt className="text-muted-foreground">{detail.term}</dt>
              <dd
                className={cn(
                  "min-w-0 text-end tabular-nums",
                  detail.warn ? "text-warning-foreground" : "text-foreground/80",
                )}
              >
                {detail.value}
              </dd>
            </Fragment>
          ))}
        </dl>
      ) : null}
    </section>
  );
}

function toneText(tone: UsageTone) {
  if (tone === "error") return "text-error-foreground";
  if (tone === "warning") return "text-warning-foreground";
  return "text-foreground/80";
}
