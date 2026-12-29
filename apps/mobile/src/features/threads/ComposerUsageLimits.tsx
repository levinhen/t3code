import { providerClients } from "@t3tools/client-runtime/provider-clients";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UsageLimitsReport } from "@t3tools/contracts/providerUsageLimits";
import { T, useGT, part, plural, useLocale } from "gt-react-native";
import type { ThreadContextUsage } from "@t3tools/client-runtime/state/context-usage";
import type { ThreadUsageSummary } from "@t3tools/client-runtime/state/turn-usage";
import { formatCount, formatPercent, formatTokens } from "@t3tools/shared/usageFormat";
import type { ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { AccountLimits, ResetCredits } from "../usage/UsageLimitsSection";
import { ComposerContextSection } from "./ComposerContextSection";

const NO_LIMITS: UsageLimitsReport = {
  createdAt: new Date(0).toISOString(),
  accounts: [],
  notices: [],
};

function ComposerThreadUsageSection({
  usage,
  bordered,
  trailing,
}: {
  readonly usage: ThreadUsageSummary;
  readonly bordered: boolean;
  readonly trailing?: ReactNode;
}) {
  const gt = useGT();
  const locale = useLocale();
  const turnsLabel =
    usage.turns > 0
      ? gt`${plural(
          { count: usage.turns },
          { one: "1 turn", other: part`${{ count: usage.turns }} turns` },
        )}`
      : null;
  const stepsLabel =
    usage.steps > 0
      ? gt`${plural(
          { count: usage.steps },
          { one: "1 step", other: part`${{ count: usage.steps }} steps` },
        )}`
      : null;
  const countsText =
    turnsLabel !== null && stepsLabel !== null
      ? gt`${{ turns: turnsLabel }} ${{ steps: stepsLabel }}`
      : (turnsLabel ?? stepsLabel);
  const speedText =
    usage.outputTokensPerSecond === null
      ? null
      : gt`${{ speed: formatCount(usage.outputTokensPerSecond, locale) }} tok/s`;
  const speedLine =
    countsText !== null && speedText !== null
      ? `${countsText} · ${speedText}`
      : (countsText ?? speedText);
  const tokensLine =
    usage.totalTokens > 0
      ? usage.cacheHitRate !== null
        ? gt`${{ tokens: formatTokens(usage.totalTokens, locale) }} tok · Cache hit ${{ rate: formatPercent(usage.cacheHitRate, 0, locale) }}`
        : gt`${{ tokens: formatTokens(usage.totalTokens, locale) }} tok`
      : null;

  return (
    <View
      className={bordered ? "gap-2 border-t border-border-subtle px-4 py-3" : "gap-2 px-4 py-3"}
    >
      <View className="flex-row items-center gap-2">
        <Text className="min-w-0 flex-1 text-base font-t3-medium text-foreground">
          {gt`Conversation usage`}
        </Text>
        {trailing}
      </View>
      <View className="flex-row flex-wrap items-center gap-x-4 gap-y-1.5">
        {speedLine !== null ? (
          <View className="flex-row items-center gap-1.5">
            <SymbolView
              name="gauge.with.dots.needle.33percent"
              size={14}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
            <Text className="text-xs font-t3-medium tabular-nums text-foreground-muted">
              {speedLine}
            </Text>
          </View>
        ) : null}
        {tokensLine !== null ? (
          <View className="flex-row items-center gap-1.5">
            <SymbolView
              name="cylinder.split.1x2"
              size={14}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
            <Text className="text-xs font-t3-medium tabular-nums text-foreground-muted">
              {tokensLine}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

export function ComposerUsageLimits({
  report: limitsReport,
  context = null,
  threadUsage = null,
  environmentId,
  maxHeight,
  onClose,
}: {
  readonly report: UsageLimitsReport | null;
  /** The thread's context, shown above its limits. */
  readonly context?: ThreadContextUsage | null;
  readonly threadUsage?: ThreadUsageSummary | null;
  readonly environmentId: EnvironmentId;
  readonly maxHeight: number;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const report = limitsReport ?? NO_LIMITS;
  const now = Date.parse(report.createdAt);
  const showThreadUsage =
    threadUsage !== null &&
    (threadUsage.totalTokens > 0 || threadUsage.turns > 0 || threadUsage.steps > 0);
  const hasTopSection = context !== null || showThreadUsage;
  const close = (
    <Pressable
      accessibilityLabel={gt`Dismiss usage limits`}
      accessibilityRole="button"
      hitSlop={12}
      onPress={onClose}
      className="-me-1 p-1 active:opacity-60"
    >
      <SymbolView name="xmark" size={14} tintColorClassName="accent-icon-muted" type="monochrome" />
    </Pressable>
  );
  return (
    <View className="overflow-hidden rounded-[20px] border-continuous bg-card">
      <ScrollView bounces={false} showsVerticalScrollIndicator={false} style={{ maxHeight }}>
        {context ? <ComposerContextSection usage={context} trailing={close} /> : null}
        {showThreadUsage && threadUsage ? (
          <ComposerThreadUsageSection
            usage={threadUsage}
            bordered={context !== null}
            trailing={context === null ? close : undefined}
          />
        ) : null}
        {report.accounts.map((account, index) => {
          const resetCreditInput =
            account.resetCreditInput ??
            (account.instanceId ? { instanceId: account.instanceId } : undefined);
          const driverLabel = providerClients.get(account.driver)?.label ?? account.driver;
          return (
            <AccountLimits
              key={account.id}
              dense
              first={index === 0 && !hasTopSection}
              driver={account.driver}
              accentColor={account.accentColor}
              label={driverLabel}
              instanceLabel={
                account.instanceId
                  ? account.displayName?.trim() ||
                    (String(account.instanceId) !== String(account.driver)
                      ? account.instanceId
                      : driverLabel)
                  : account.label
              }
              detail={account.plan}
              limits={account.limits}
              now={now}
              trailing={index === 0 && !hasTopSection ? close : undefined}
              footer={
                resetCreditInput && account.limits.resetCredits ? (
                  <ResetCredits
                    dense
                    environmentId={environmentId}
                    input={resetCreditInput}
                    credits={account.limits.resetCredits}
                    now={now}
                  />
                ) : undefined
              }
            />
          );
        })}
        {report.accounts.length === 0 && (!hasTopSection || report.notices.length > 0) ? (
          <View
            className={`flex-row items-center gap-3 px-4 pt-3 ${hasTopSection ? "border-t border-border-subtle" : ""}`}
          >
            <Text className="min-w-0 flex-1 text-base text-foreground">
              <T>Usage limits</T>
            </Text>
            {hasTopSection ? null : close}
          </View>
        ) : null}
        {report.notices.map((notice) => (
          <Text
            key={notice}
            className={
              report.accounts.length === 0
                ? "px-4 py-3 text-xs text-foreground-muted"
                : "border-t border-border-subtle px-4 py-3 text-xs text-foreground-muted"
            }
          >
            {notice}
          </Text>
        ))}
      </ScrollView>
    </View>
  );
}
