import {
  type ContextBreakdownRowId,
  contextBreakdownRows,
  contextWindowTone,
  type ThreadContextUsage,
} from "@t3tools/client-runtime/state/context-usage";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { msg, T, useGT, useLocale, useMessages, type Msg } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

const ROW_LABEL: Record<ContextBreakdownRowId, string | Msg> = {
  systemPrompt: msg("System prompt"),
  systemTools: msg("System tools"),
  mcpTools: msg("MCP tools"),
  customAgents: msg("Custom agents"),
  memoryFiles: msg("Memory files"),
  skills: msg({ context: "context window breakdown row" })`Skills`,
  messages: msg({ context: "context window breakdown row" })`Messages`,
  free: msg("Free space"),
};

// Web's breakdown palette, so a row keeps its colour across clients.
const ROW_COLOR: Record<Exclude<ContextBreakdownRowId, "free">, readonly [string, string]> = {
  systemPrompt: ["#257de0", "#338ced"],
  systemTools: ["#f47230", "#e76624"],
  mcpTools: ["#00b894", "#00a888"],
  customAgents: ["#f2a600", "#d28e05"],
  memoryFiles: ["#ee7fac", "#e24d8b"],
  skills: ["#008a17", "#0aac23"],
  messages: ["#6a4ce2", "#9887ef"],
};

/**
 * The thread's context window, measured against where it compacts. When the provider reports what
 * fills it, the section expands to split the window by that.
 */
export function ComposerContextSection(props: {
  readonly usage: ThreadContextUsage;
  readonly trailing?: ReactNode;
}) {
  const { window, limit, usedPercent } = props.usage;
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const dark = useAppearancePreferences().themeAppearance === "dark";
  const [expanded, setExpanded] = useState(false);
  const rows = contextBreakdownRows(window.usedTokens, limit, props.usage.breakdown);
  const threshold = window.autoCompactThreshold ?? null;
  const tick =
    limit !== null && threshold !== null && threshold > 0 && threshold < limit
      ? (threshold / limit) * 100
      : null;
  const tone = usedPercent === null ? null : contextWindowTone(usedPercent);
  const usedTokens = formatTokens(window.usedTokens);
  const share = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const colorOf = (id: ContextBreakdownRowId) =>
    id === "free" ? undefined : ROW_COLOR[id][dark ? 1 : 0];
  return (
    <View className="gap-3 px-4 py-3">
      <View className="flex-row items-center gap-2">
        <Text className="min-w-0 flex-1 text-base font-t3-medium text-foreground">
          {gt({ context: "context window row label" })`Context`}
        </Text>
        <Text
          className={cn(
            "text-sm font-t3-medium tabular-nums",
            tone === "error"
              ? "text-danger-foreground"
              : tone === "warning"
                ? "text-warning-foreground"
                : "text-foreground",
          )}
        >
          {usedPercent !== null && limit !== null
            ? `${usedPercent}% · ${usedTokens}/${formatTokens(limit)}`
            : usedTokens}
        </Text>
        {props.trailing}
      </View>
      {usedPercent !== null ? (
        <View className="gap-1">
          <View className="h-3 justify-center">
            <View className="h-1.5 flex-row overflow-hidden rounded-full bg-subtle">
              <View
                className={cn(
                  "h-full rounded-full",
                  tone === "error"
                    ? "bg-danger-foreground"
                    : tone === "warning"
                      ? "bg-warning-foreground"
                      : "bg-foreground-muted",
                )}
                style={{ flex: usedPercent }}
              />
              <View style={{ flex: 100 - usedPercent }} />
            </View>
            {tick !== null ? (
              <View
                className="absolute top-px bottom-px w-0.5 rounded-full bg-foreground"
                style={{ left: `${tick}%`, marginLeft: -1 }}
              />
            ) : null}
          </View>
          {threshold !== null && threshold > 0 ? (
            <Text className="text-xs text-foreground-tertiary">
              {gt`Compacts automatically at about ${{ tokens: threshold.toLocaleString(locale) }} tokens.`}
            </Text>
          ) : null}
        </View>
      ) : null}
      {rows === null ? null : (
        <View className="gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            className="-my-2 min-h-11 flex-row items-center gap-1 self-start active:opacity-60"
            onPress={() => setExpanded((current) => !current)}
          >
            <Text className="text-sm font-t3-medium text-primary">
              {expanded ? <T>Hide breakdown</T> : <T>Show breakdown</T>}
            </Text>
            <SymbolView
              name={expanded ? "chevron.up" : "chevron.down"}
              size={10}
              tintColorClassName="accent-primary"
              type="monochrome"
            />
          </Pressable>
          {expanded ? (
            <View className="gap-2">
              <View className="h-1.5 flex-row gap-0.5">
                {rows.map((row, index) => (
                  <View
                    key={row.id}
                    className={cn(
                      "min-w-0.5",
                      row.id === "free" && "bg-subtle-strong",
                      index === 0 && "rounded-l-full",
                      index === rows.length - 1 && "rounded-r-full",
                    )}
                    style={{ flex: row.tokens, backgroundColor: colorOf(row.id) }}
                  />
                ))}
              </View>
              {rows.map((row) => (
                <View key={row.id} className="flex-row items-center gap-2">
                  <View
                    className={cn("size-2 rounded-full", row.id === "free" && "bg-subtle-strong")}
                    style={{ backgroundColor: colorOf(row.id) }}
                  />
                  <Text className="min-w-0 flex-1 text-sm text-foreground-muted" numberOfLines={1}>
                    {m(ROW_LABEL[row.id])}
                  </Text>
                  <Text className="text-sm font-t3-medium tabular-nums text-foreground">
                    {formatTokens(row.tokens)}
                  </Text>
                  <Text className="w-14 text-right text-sm tabular-nums text-foreground-muted">
                    {share.format(row.share)}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
}
