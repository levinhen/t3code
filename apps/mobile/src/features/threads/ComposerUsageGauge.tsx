import type { ThreadContextUsage } from "@t3tools/client-runtime/state/context-usage";
import { tightestThreadLimit } from "@t3tools/client-runtime/state/thread-usage-limits";
import type { ThreadUsageSummary } from "@t3tools/client-runtime/state/turn-usage";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import { useGT } from "gt-react-native";
import { Pressable } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import { useNowMinuteMs } from "../../lib/clock";

export interface ComposerUsage {
  readonly context: ThreadContextUsage | null;
  readonly threadUsage?: ThreadUsageSummary | null;
  /** The context share the next send carries; null when it starts a fresh context. */
  readonly sendPercent: number | null;
  /** Opens or closes the usage panel above the composer. */
  readonly onToggle: () => void;
}

// The usage panel's own bar thresholds, so the gauge and the row it opens agree.
function limitTone(left: number) {
  return left <= 10 ? "error" : left <= 30 ? "warning" : null;
}

/**
 * The room left in the selected model's tightest limit window. Without readable limits it stays as
 * an icon while the thread has a context reading, so the usage panel's Context section is reachable.
 */
export function ComposerUsageGauge(props: {
  readonly size: "regular" | "large";
  readonly selection: ModelSelection;
  readonly serverConfig: ServerConfig | null;
  readonly context: ThreadContextUsage | null;
  readonly threadUsage?: ThreadUsageSummary | null | undefined;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const now = useNowMinuteMs();
  const { smallIconSize } = useAndroidControlSizing();
  const tightest = tightestThreadLimit(
    props.selection.instanceId,
    props.selection.model,
    props.serverConfig?.providers ?? [],
    props.serverConfig?.usageLimitSources ?? [],
    now,
  );
  const hasThreadUsage = (props.threadUsage?.totalTokens ?? 0) > 0;
  if (tightest === null && props.context === null && !hasThreadUsage) return null;
  const tone = tightest === null ? null : limitTone(tightest.left);
  const contextUsed = props.context?.usedPercent ?? null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        tightest === null
          ? gt`Context usage`
          : gt`Usage limits: ${{ label: tightest.label }} ${{ left: tightest.left }}% left`
      }
      accessibilityValue={
        contextUsed === null ? undefined : { text: gt`Context: ${{ used: contextUsed }}% used` }
      }
      accessibilityHint={gt`Shows context and usage limits`}
      className="h-[44px] min-w-[44px] shrink-0 flex-row items-center justify-center gap-1 rounded-xl px-1.5 active:bg-subtle"
      onPress={props.onPress}
    >
      <SymbolView
        name="gauge.with.dots.needle.33percent"
        size={props.size === "large" ? 20 : smallIconSize}
        tintColorClassName={
          tone === "error"
            ? "accent-danger-foreground"
            : tone === "warning"
              ? "accent-warning-foreground"
              : "accent-icon-muted"
        }
        type="monochrome"
      />
      {tightest === null ? null : (
        <Text
          className={cn(
            "font-t3-medium tabular-nums",
            props.size === "large" ? "text-base" : "text-sm",
            tone === "error"
              ? "text-danger-foreground"
              : tone === "warning"
                ? "text-warning-foreground"
                : "text-foreground-muted",
          )}
          numberOfLines={1}
        >
          {tightest.left}%
        </Text>
      )}
    </Pressable>
  );
}
