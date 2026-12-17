import type {
  EnvironmentId,
  NextStepActivity,
  OrchestrationV2NextStep,
  OrchestrationV2Run,
  RunId,
} from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import type { Thread } from "../../types";
import { useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { offeredPromptSuggestion } from "@t3tools/client-runtime/state/thread-activity-announcement";
import { asUnstarted } from "./compactionKeepsSuggestion";

export { offeredPromptSuggestion };

// Dismissed suggestions, keyed by environment and run, shared by every mounted composer and kept
// across remounts. Run ids derive from thread ids, which can repeat across environments.
let dismissedKeys: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const subscribeDismissed = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const readDismissed = () => dismissedKeys;
const dismissKey = (environmentId: EnvironmentId, runId: RunId) => `${environmentId}\u0000${runId}`;
// Runs whose card this page already logged as shown, so remounts and other composers do not repeat it.
const shownKeys = new Set<string>();

/**
 * The suggestion to insert when Tab or the hint accepts it. The hint unmounts a render after
 * typing starts, so a late accept must not prepend the suggestion to a draft that has text.
 */
export function promptSuggestionToAccept(suggestion: string | null, draft: string): string | null {
  return draft.length === 0 ? suggestion : null;
}

/**
 * The provider's predicted next prompt, while the run that produced it is the thread's latest
 * completed run and Escape has not dismissed it.
 */
export function usePromptSuggestion(
  environmentId: EnvironmentId,
  thread: Thread | undefined,
  runs: ReadonlyArray<OrchestrationV2Run>,
  /** The latest run is a bare `/compact`; see compactionsAsUnstarted. */
  latestRunCompacts: boolean,
): {
  readonly suggestion: string | null;
  /** Steps an agent offered for the run, shown on a card; `suggestion` is then the first one. */
  readonly nextSteps: ReadonlyArray<OrchestrationV2NextStep> | null;
  readonly runId: RunId | null;
  readonly dismiss: () => void;
  /** Saves what the user did with the next steps in the server's local behavior log. */
  readonly recordNextStep: (activity: NextStepActivity, step?: number) => void;
} {
  // A server too old for the method decodes promptSuggestionsEnabled as false but
  // nextStepSuggestionsEnabled as true; its failed subscription leaves `data` null.
  const serverSettings = useServerConfigs().get(environmentId)?.settings;
  const enabled =
    serverSettings?.promptSuggestionsEnabled === true ||
    serverSettings?.nextStepSuggestionsEnabled === true;
  const { data } = useEnvironmentQuery(
    // A local draft has no run, and so no suggestion, until its first send.
    enabled && thread?.latestRun
      ? orchestrationEnvironment.v2.promptSuggestion({
          environmentId,
          input: { threadId: thread.id },
        })
      : null,
  );
  const record = useAtomCommand(orchestrationEnvironment.v2.recordNextStepActivity, {
    reportFailure: false,
    reportDefect: false,
  });
  const dismissed = useSyncExternalStore(subscribeDismissed, readDismissed);
  const latestRun =
    latestRunCompacts && thread?.latestRun ? asUnstarted(thread.latestRun) : thread?.latestRun;
  const offered = offeredPromptSuggestion(data, latestRun, runs);
  const shown =
    offered && !dismissed.has(dismissKey(environmentId, offered.runId)) ? offered : null;
  const recordNextStep = (activity: NextStepActivity, step?: number) => {
    if (thread === undefined || !shown?.nextSteps?.length) return;
    const key = dismissKey(environmentId, shown.runId);
    if (activity === "shown") {
      if (shownKeys.has(key)) return;
      shownKeys.add(key);
    }
    void record({
      environmentId,
      input: {
        threadId: thread.id,
        runId: shown.runId,
        activity,
        ...(step === undefined ? {} : { step }),
      },
    });
  };
  return {
    suggestion: shown?.text ?? null,
    nextSteps: shown?.nextSteps ?? null,
    runId: shown?.runId ?? null,
    dismiss: () => {
      if (offered === null) return;
      if (shown !== null) recordNextStep("dismissed");
      dismissedKeys = new Set(dismissedKeys).add(dismissKey(environmentId, offered.runId));
      for (const listener of listeners) listener();
    },
    recordNextStep,
  };
}
