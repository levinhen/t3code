import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  OrchestrationV2NextStep,
  ProjectId,
  TaskGroupId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CornerDownLeftIcon, LightbulbIcon, SquarePenIcon } from "lucide-react";

import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { Kbd } from "../ui/kbd";
import { ComposerBanner } from "./ComposerBanner";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

const tabStepIndex = (steps: ReadonlyArray<OrchestrationV2NextStep>) =>
  steps.findIndex((step) => !step.newThread);

/** The step Tab fills into the composer: the first one that continues this thread. */
export function nextStepForTab(steps: ReadonlyArray<OrchestrationV2NextStep>): string | null {
  return steps[tabStepIndex(steps)]?.prompt ?? null;
}

/**
 * The card above the composer with the next steps an agent offered (`suggest_next_steps`). A
 * step sends at once; a new-thread step opens a new thread with the step in its composer.
 */
export function useNextStepsBannerItems(input: {
  readonly steps: ReadonlyArray<OrchestrationV2NextStep> | null;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly taskGroupId: TaskGroupId | null;
  readonly onSend: (prompt: string) => void;
  readonly onDismiss: () => void;
}): ReadonlyArray<ComposerBannerStackItem> {
  const gt = useGT();
  const newThread = useNewThreadHandler();
  const { steps, environmentId, projectId, taskGroupId, onSend, onDismiss } = input;
  if (steps === null || steps.length === 0) return [];
  const tabIndex = tabStepIndex(steps);
  const startInNewThread = (prompt: string) => {
    if (projectId === null) return;
    // Coming back to this thread should not offer the step again.
    onDismiss();
    void newThread(scopeProjectRef(environmentId, projectId), {
      prompt,
      ...(taskGroupId === null ? {} : { taskGroupId }),
    });
  };
  return [
    {
      id: "next-steps",
      variant: "default",
      icon: <LightbulbIcon />,
      title: steps.length === 1 ? gt`Next step` : gt`Next steps`,
      dismissLabel: gt`Dismiss suggested next steps`,
      onDismiss,
      children: (
        <ul role="list" aria-label={gt`Suggested next steps`} className="contents">
          {steps.map((step, index) => (
            <ComposerBanner.Row
              render={<li />}
              // The server drops repeated prompts.
              key={step.prompt}
              data-next-step={index}
              className="relative rounded-sm hover:bg-foreground/5"
            >
              <ComposerBanner.Icon className="text-muted-foreground">
                {step.newThread ? <SquarePenIcon /> : <CornerDownLeftIcon />}
              </ComposerBanner.Icon>
              <ComposerBanner.Content>
                <button
                  type="button"
                  className="min-w-0 flex-1 cursor-pointer truncate text-left text-foreground/80 outline-none before:absolute before:inset-0 before:rounded-sm hover:text-foreground focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring disabled:cursor-default"
                  aria-label={
                    step.newThread
                      ? gt`Start in a new thread: ${{ prompt: step.prompt }}`
                      : gt`Send: ${{ prompt: step.prompt }}`
                  }
                  disabled={step.newThread && projectId === null}
                  // Keeps focus in the composer, where Tab and Escape still work.
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() =>
                    step.newThread ? startInNewThread(step.prompt) : onSend(step.prompt)
                  }
                >
                  {step.prompt}
                </button>
              </ComposerBanner.Content>
              <ComposerBanner.Actions>
                {step.newThread ? (
                  <span className="shrink-0 text-muted-foreground">{gt`New thread`}</span>
                ) : null}
                {index === tabIndex ? <Kbd variant="outline">⇥ Tab</Kbd> : null}
              </ComposerBanner.Actions>
            </ComposerBanner.Row>
          ))}
        </ul>
      ),
    },
  ];
}
