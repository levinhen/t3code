import { providerClients } from "@t3tools/client-runtime/provider-clients";
import type { ThreadContextUsage } from "@t3tools/client-runtime/state/context-usage";
import type { EnvironmentId, UsageLimitsReport } from "@t3tools/contracts";
import { T, useGT } from "gt-react-native";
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

export function ComposerUsageLimits({
  report: limitsReport,
  context = null,
  environmentId,
  maxHeight,
  onClose,
}: {
  readonly report: UsageLimitsReport | null;
  /** The thread's context, shown above its limits. */
  readonly context?: ThreadContextUsage | null;
  readonly environmentId: EnvironmentId;
  readonly maxHeight: number;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const report = limitsReport ?? NO_LIMITS;
  const now = Date.parse(report.createdAt);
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
        {report.accounts.map((account, index) => {
          const resetCreditInput =
            account.resetCreditInput ??
            (account.instanceId ? { instanceId: account.instanceId } : undefined);
          const driverLabel = providerClients.get(account.driver)?.label ?? account.driver;
          return (
            <AccountLimits
              key={account.id}
              dense
              first={index === 0 && !context}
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
              trailing={index === 0 && !context ? close : undefined}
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
        {report.accounts.length === 0 && (!context || report.notices.length > 0) ? (
          <View
            className={`flex-row items-center gap-3 px-4 pt-3 ${context ? "border-t border-border-subtle" : ""}`}
          >
            <Text className="min-w-0 flex-1 text-base text-foreground">
              <T>Usage limits</T>
            </Text>
            {context ? null : close}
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
