import type { UsageProviderKind } from "@t3tools/contracts/usage";

import { cn } from "~/lib/utils";
import type { DayColumn } from "./UsageProviderChart";
import { PROVIDER_PRESENTATION } from "./usageProviders";

/** One stacked bar per period, so a bar's height is the period's total. */
export function UsageProviderBars({
  periods,
  columns,
  stackOrder,
  loadingProviders,
  max,
  plotShare,
}: {
  readonly periods: readonly string[];
  readonly columns: readonly DayColumn[];
  /** Bottom to top. */
  readonly stackOrder: readonly UsageProviderKind[];
  readonly loadingProviders: ReadonlySet<UsageProviderKind>;
  readonly max: number;
  /** Fraction of the plot's height that `max` reaches. */
  readonly plotShare: number;
}) {
  return (
    <div aria-hidden className="absolute inset-0 flex">
      {periods.map((period, index) => {
        const column = columns[index];
        if (column === undefined || column.total <= 0 || max <= 0) {
          return <div key={period} className="flex-1" />;
        }
        return (
          <div key={period} className="flex min-w-0 flex-1 items-end justify-center">
            <div
              className="flex min-h-px w-3/4 max-w-8 flex-col-reverse gap-px overflow-hidden rounded-t-xs"
              style={{ height: `${(column.total / max) * plotShare * 100}%` }}
            >
              {stackOrder.map((provider) => {
                const value = column.bands.find((band) => band.provider === provider)?.value ?? 0;
                if (value <= 0) return null;
                return (
                  <div
                    key={provider}
                    className={cn(
                      "min-h-0 basis-0 transition-opacity",
                      loadingProviders.has(provider) && "opacity-40 delay-150",
                    )}
                    style={{
                      flexGrow: (value / column.total) * 100,
                      backgroundColor: PROVIDER_PRESENTATION[provider].color,
                    }}
                  />
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
