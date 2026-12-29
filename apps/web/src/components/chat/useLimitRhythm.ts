import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UsageRhythm } from "@t3tools/contracts/usageRhythm";
import { type PaceRhythm, paceRhythm } from "@t3tools/shared/usagePace";
import { AsyncResult, Atom } from "effect/reactivity";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";

const NO_RHYTHM_ATOM = Atom.make(AsyncResult.initial<UsageRhythm>());

/** The hours limit pace and forecasts follow; null keeps them on the clock. */
export function useLimitRhythm(environmentId: EnvironmentId | null): PaceRhythm | null {
  // Every surface reads the same hours: the local server's turns, else the environment in view.
  const source = usePrimaryEnvironmentId() ?? environmentId;
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const result = useAtomValue(
    source === null
      ? NO_RHYTHM_ATOM
      : serverEnvironment.usageRhythm({ environmentId: source, input: { timeZone } }),
  );
  return AsyncResult.isSuccess(result) ? paceRhythm(result.value) : null;
}
