import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  NextStepActivity,
  OrchestrationV2NextStep,
  ProjectId,
  TaskGroupId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CornerDownLeftIcon, LightbulbIcon, SquarePenIcon, XIcon } from "lucide-react";
import { useEffect } from "react";

import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";

/** The step Tab fills into the composer: the first one that continues this thread. */
export const tabStepIndex = (steps: ReadonlyArray<OrchestrationV2NextStep>) =>
  steps.findIndex((step) => !step.newThread);

export function nextStepForTab(steps: ReadonlyArray<OrchestrationV2NextStep>): string | null {
  return steps[tabStepIndex(steps)]?.prompt ?? null;
}

/**
 * The next steps an agent offered (`suggest_next_steps`), drawn at the end of the timeline under
 * the turn that offered them. A step sends at once; a new-thread step opens a new thread with the
 * step in its composer.
 */
export function NextStepsCard(props: {
  readonly steps: ReadonlyArray<OrchestrationV2NextStep>;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly taskGroupId: TaskGroupId | null;
  readonly onSend: (prompt: string) => void;
  readonly onDismiss: () => void;
  readonly onActivity: (activity: NextStepActivity, step?: number) => void;
}) {
  const gt = useGT();
  const newThread = useNewThreadHandler();
  const { steps, environmentId, projectId, taskGroupId, onSend, onDismiss, onActivity } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the server's local behavior log the card was shown; onActivity records each run once
  useEffect(() => {
    onActivity("shown");
  }, [onActivity]);
  const tabIndex = tabStepIndex(steps);
  const pick = (step: OrchestrationV2NextStep, index: number) => {
    if (!step.newThread) {
      onActivity("sent", index);
      onSend(step.prompt);
      return;
    }
    if (projectId === null) return;
    onActivity("new_thread", index);
    // Coming back to this thread should not offer the step again.
    onDismiss();
    void newThread(scopeProjectRef(environmentId, projectId), {
      prompt: step.prompt,
      ...(taskGroupId === null ? {} : { taskGroupId }),
    });
  };
  return (
    <section
      aria-label={gt`Suggested next steps`}
      data-next-steps-card
      className="mt-1 mb-3 flex min-w-0 flex-col gap-0.5 rounded-xl border border-border/60 bg-card p-1.5"
    >
      <div className="flex items-center gap-1.5 ps-2 text-xs text-muted-foreground">
        <LightbulbIcon className="size-3.5 shrink-0 text-icon-muted" aria-hidden />
        <span className="min-w-0 flex-1">
          {steps.length === 1 ? gt`Next step` : gt`Next steps`}
        </span>
        <Button
          type="button"
          size="icon-micro"
          variant="ghost-muted"
          aria-label={gt`Dismiss suggested next steps`}
          onClick={onDismiss}
        >
          <XIcon />
        </Button>
      </div>
      <ul role="list" className="flex min-w-0 flex-col">
        {steps.map((step, index) => (
          // The server drops repeated prompts.
          <li key={step.prompt} data-next-step={index}>
            <button
              type="button"
              className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-foreground/85 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default disabled:opacity-60"
              aria-label={
                step.newThread
                  ? gt`Start in a new thread: ${{ prompt: step.prompt }}`
                  : gt`Send: ${{ prompt: step.prompt }}`
              }
              disabled={step.newThread && projectId === null}
              // Keeps focus in the composer, where Tab and Escape still work.
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => pick(step, index)}
            >
              <span aria-hidden className="flex size-3.5 shrink-0 text-icon-muted">
                {step.newThread ? <SquarePenIcon /> : <CornerDownLeftIcon />}
              </span>
              <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{step.prompt}</span>
              {step.newThread ? (
                <span className="shrink-0 text-xs text-muted-foreground">{gt`New thread`}</span>
              ) : null}
              {index === tabIndex ? <Kbd variant="outline">⇥ Tab</Kbd> : null}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
