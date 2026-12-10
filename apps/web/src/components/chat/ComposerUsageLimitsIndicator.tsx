import type {
  EnvironmentId,
  ProviderInstanceId,
  ServerProvider,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { GaugeIcon } from "lucide-react";
import { memo } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";
import { tightestThreadLimit } from "@t3tools/client-runtime/state/thread-usage-limits";
import { limitTone, ThreadDetailsUsage } from "./ThreadDetailsUsage";

/** The room left in the selected provider's tightest limit; opens the thread details limit rows. */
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
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <ComposerControl
                  size="xs"
                  data-composer-usage-limits={left}
                  aria-label={gt`Usage limits: ${{ label }} ${{ left }}% left`}
                />
              }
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
        </TooltipTrigger>
        <TooltipPopup>{gt`${{ label }}: ${{ left }}% left`}</TooltipPopup>
      </Tooltip>
      <PopoverPopup side="top" align="end" width="sm" padding="none">
        <ThreadDetailsUsage
          environmentId={environmentId}
          providerInstanceId={providerInstanceId}
          model={model}
          providers={providers}
          sources={sources}
        />
      </PopoverPopup>
    </Popover>
  );
});
