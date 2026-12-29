import type { RunId } from "@t3tools/contracts/baseSchemas";
import { type RefObject, useEffect, useRef } from "react";

import type { ChatComposerHandle } from "./ChatComposer";

interface RunObservation {
  readonly runningRunId: RunId | null;
  readonly latestRun: { readonly runId: RunId; readonly status: string } | null;
  readonly latestRunSettled: boolean;
}

/** Follows the run this view saw running; `completed` is true once, when that run settles as completed. */
export function observeRunCompletion(
  watchedRunId: RunId | null,
  observation: RunObservation,
): { readonly watchedRunId: RunId | null; readonly completed: boolean } {
  if (observation.runningRunId !== null) {
    return { watchedRunId: observation.runningRunId, completed: false };
  }
  if (watchedRunId === null || observation.latestRun?.runId !== watchedRunId) {
    return { watchedRunId: null, completed: false };
  }
  // The runtime and the run's status can settle in different updates; wait for both.
  if (!observation.latestRunSettled) return { watchedRunId, completed: false };
  return { watchedRunId: null, completed: observation.latestRun.status === "completed" };
}

/** Plays the composer's finish glow when a run this view saw running completes. */
export function useComposerCompletionFx(
  composerRef: RefObject<ChatComposerHandle | null>,
  observation: RunObservation,
) {
  const watchedRunIdRef = useRef<RunId | null>(null);
  const { runningRunId, latestRunSettled } = observation;
  const latestRunId = observation.latestRun?.runId ?? null;
  const latestRunStatus = observation.latestRun?.status ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts an imperative WebGL animation when the watched run finishes
  useEffect(() => {
    const next = observeRunCompletion(watchedRunIdRef.current, {
      runningRunId,
      latestRun:
        latestRunId === null || latestRunStatus === null
          ? null
          : { runId: latestRunId, status: latestRunStatus },
      latestRunSettled,
    });
    watchedRunIdRef.current = next.watchedRunId;
    if (next.completed) composerRef.current?.playInteractionEffect("complete");
  }, [composerRef, latestRunId, latestRunSettled, latestRunStatus, runningRunId]);
}
