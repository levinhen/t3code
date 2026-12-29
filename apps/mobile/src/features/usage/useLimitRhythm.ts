import { useAtomValue } from "@effect/atom-react";
import type { UsageRhythm } from "@t3tools/contracts/usageRhythm";
import { type PaceRhythm, paceRhythm } from "@t3tools/shared/usagePace";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";

const NO_RHYTHM_ATOM = Atom.make(AsyncResult.initial<UsageRhythm>());

// The user's hours are the same on every server, so the first connected one answers for all.
const rhythmSourceAtom = Atom.make((get) => {
  for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
    if (presentation.connection.phase === "connected") return environmentId;
  }
  return null;
});

/** The hours limit pace follows; null keeps it on the clock. */
export function useLimitRhythm(): PaceRhythm | null {
  const source = useAtomValue(rhythmSourceAtom);
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const result = useAtomValue(
    source === null
      ? NO_RHYTHM_ATOM
      : serverEnvironment.usageRhythm({ environmentId: source, input: { timeZone } }),
  );
  return AsyncResult.isSuccess(result) ? paceRhythm(result.value) : null;
}
