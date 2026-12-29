import { useAtomValue } from "@effect/atom-react";
import {
  offeredPromptSuggestion,
  suggestedNextSteps,
} from "@t3tools/client-runtime/state/thread-activity-announcement";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2PromptSuggestion,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useMemo } from "react";

import { environmentPresentations } from "../../state/environments.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";

const NO_SUGGESTION = Atom.make(AsyncResult.initial<OrchestrationV2PromptSuggestion>()).pipe(
  Atom.withLabel("nitro-prompt-suggestion:none"),
);

/** Only the latest completed turn can offer a card. */
export function usePromptSuggestion(
  environmentId: EnvironmentId,
  shell: EnvironmentThreadShell | null,
  runs: ReadonlyArray<OrchestrationV2Run>,
) {
  const settings = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.serverConfig?.settings,
  );
  const enabled = settings?.promptSuggestionsEnabled || settings?.nextStepSuggestionsEnabled;
  const result = useAtomValue(
    enabled && shell?.latestRun
      ? orchestrationEnvironment.v2.promptSuggestion({
          environmentId,
          input: { threadId: shell.id },
        })
      : NO_SUGGESTION,
  );
  const suggestion = offeredPromptSuggestion(
    AsyncResult.getOrElse(result, () => null),
    shell?.latestRun,
    runs,
  );
  const projectId = shell?.projectId;
  return useMemo(() => {
    const steps = suggestedNextSteps(suggestion, settings);
    if (!suggestion || !projectId || !steps) return null;
    return {
      runId: suggestion.runId,
      projectId,
      steps,
      persisted: Boolean(suggestion.nextSteps?.length),
    };
  }, [projectId, settings, suggestion]);
}
