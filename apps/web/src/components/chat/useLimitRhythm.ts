import { useAtomValue } from "@effect/atom-react";
import {
  type LimitRhythm,
  limitRhythm,
  officeHoursRhythm,
} from "@t3tools/client-runtime/state/thread-usage-limits";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { serverEnvironment } from "../../state/server";

/** The hours limit forecasts follow; null until the environment first answers. */
export function useLimitRhythm(
  environmentId: EnvironmentId,
  driver: string | null,
): LimitRhythm | null {
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const result = useAtomValue(
    serverEnvironment.usageRhythm({ environmentId, input: { timeZone } }),
  );
  if (AsyncResult.isSuccess(result)) return limitRhythm(result.value, driver);
  return AsyncResult.isFailure(result) ? officeHoursRhythm(timeZone) : null;
}
