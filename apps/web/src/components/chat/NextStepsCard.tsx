import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  NextStepActivity,
  OrchestrationV2NextStep,
  ProjectId,
  TaskGroupId,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  CornerDownRightIcon,
  LightbulbIcon,
  ListPlusIcon,
  PencilIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import { useEffect } from "react";

import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useBacklogActions } from "../status/StatusBacklog";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { stackedThreadToast, toastManager } from "../ui/toast";

/** The same-thread step the draft holds unedited, after Tab or the edit button put it there. */
export function filledStepIndex(steps: ReadonlyArray<OrchestrationV2NextStep>, draft: string) {
  return draft.length === 0
    ? -1
    : steps.findIndex((step) => !step.newThread && step.prompt === draft);
}

/**
 * The step Tab puts in the composer: the first same-thread step into an empty draft, then the next
 * one on each press while the draft still holds a step unedited. -1 when Tab has nothing to fill.
 */
export function tabStepIndex(steps: ReadonlyArray<OrchestrationV2NextStep>, draft: string) {
  const sameThread = steps.flatMap((step, index) => (step.newThread ? [] : [index]));
  if (draft.length === 0) return sameThread[0] ?? -1;
  const at = sameThread.indexOf(filledStepIndex(steps, draft));
  return at === -1 || sameThread.length < 2 ? -1 : sameThread[(at + 1) % sameThread.length]!;
}

/**
 * The next steps an agent offered (`suggest_next_steps`), drawn at the end of the timeline under
 * the turn that offered them. A step sends at once; its edit button (or ⌥-click) puts it in the
 * composer to change first. A new-thread step opens a new thread with the step in its composer.
 */
export function NextStepsCard(props: {
  readonly steps: ReadonlyArray<OrchestrationV2NextStep>;
  /** The step the draft holds unedited, or -1. */
  readonly filledIndex: number;
  /** The step Tab fills next, or -1. */
  readonly tabIndex: number;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly projectId: ProjectId | null;
  readonly taskGroupId: TaskGroupId | null;
  readonly onSend: (prompt: string) => void;
  readonly onEdit: (prompt: string) => void;
  readonly onDismiss: () => void;
  readonly onActivity: (activity: NextStepActivity, step?: number) => void;
}) {
  const gt = useGT();
  const newThread = useNewThreadHandler();
  const navigate = useNavigate();
  const backlog = useBacklogActions();
  const { steps, environmentId, projectId, taskGroupId, onSend, onEdit, onDismiss, onActivity } =
    props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the server's local behavior log the card was shown; onActivity records each run once
  useEffect(() => {
    onActivity("shown");
  }, [onActivity]);
  const startInNewThread = (step: OrchestrationV2NextStep, index: number) => {
    if (projectId === null) return;
    onActivity("new_thread", index);
    // Coming back to this thread should not offer the step again.
    onDismiss();
    void newThread(scopeProjectRef(environmentId, projectId), {
      prompt: step.prompt,
      ...(taskGroupId === null ? {} : { taskGroupId }),
    });
  };
  // Saves the step to the Status page's To start list and closes the card.
  const putOff = async (step: OrchestrationV2NextStep, index: number) => {
    if (projectId === null) return;
    const saved = await backlog.add(environmentId, {
      text: step.prompt,
      projectId,
      taskGroupId,
      sourceThreadId: props.threadId,
    });
    if (!saved) return;
    onActivity("later", index);
    onDismiss();
    const toastId = toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Saved to To start`,
        description: step.prompt,
        actionProps: {
          children: gt`View`,
          onClick: () => {
            toastManager.close(toastId);
            void navigate({ to: "/status" });
          },
        },
      }),
    );
  };
  const pick = (step: OrchestrationV2NextStep, index: number, edit: boolean) => {
    if (step.newThread) return startInNewThread(step, index);
    onActivity(edit ? "edit" : "sent", index);
    (edit ? onEdit : onSend)(step.prompt);
  };
  return (
    <section
      aria-label={gt`Suggested next steps`}
      data-next-steps-card
      className="mt-1 mb-3 flex min-w-0 flex-col gap-1 rounded-xl border border-border/60 bg-card p-1.5 motion-safe:animate-step-in"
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
      <ul role="list" className="flex min-w-0 flex-col gap-0.5">
        {steps.map((step, index) => (
          // The server drops repeated prompts. The h-5 slots match the text's line box, so icons
          // and hints stay on the first line of a two-line step.
          <li
            key={step.prompt}
            data-next-step={index}
            data-filled={index === props.filledIndex ? "" : undefined}
            className="group/step flex min-w-0 items-start rounded-md text-foreground/80 transition-colors duration-150 hover:bg-accent hover:text-foreground data-filled:bg-accent data-filled:text-foreground"
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 rounded-md py-1.5 ps-2 pe-1 text-left text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary/25 focus-visible:ring-inset disabled:cursor-default disabled:opacity-60"
              aria-label={
                step.newThread
                  ? gt`Start in a new thread: ${{ prompt: step.prompt }}`
                  : gt`Send: ${{ prompt: step.prompt }}`
              }
              disabled={step.newThread && projectId === null}
              // Keeps focus in the composer, where Tab and Escape still work.
              onPointerDown={(event) => event.preventDefault()}
              onClick={(event) => pick(step, index, event.altKey)}
            >
              <span
                aria-hidden
                className="flex h-5 shrink-0 items-center text-icon-muted transition-colors group-hover/step:text-foreground/70 group-data-filled/step:text-foreground/70 [&_svg]:size-3.5"
              >
                {step.newThread ? <SquarePenIcon /> : <CornerDownRightIcon />}
              </span>
              <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{step.prompt}</span>
              {step.newThread ? (
                <span className="flex h-5 shrink-0 items-center text-xs text-muted-foreground">
                  {gt`New thread`}
                </span>
              ) : null}
              {index === props.tabIndex ? (
                <span className="flex h-5 shrink-0 items-center">
                  <Kbd>Tab</Kbd>
                </span>
              ) : null}
            </button>
            {/* Shown on hover so three rows of buttons don't crowd the card; touch screens always show them. */}
            <span className="me-1 mt-1.5 flex shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover/step:opacity-100 group-data-filled/step:opacity-100 pointer-coarse:opacity-100">
              <Button
                type="button"
                size="icon-micro"
                variant="ghost-muted"
                aria-label={
                  step.newThread
                    ? gt`Edit in a new thread: ${{ prompt: step.prompt }}`
                    : gt`Edit before sending: ${{ prompt: step.prompt }}`
                }
                disabled={step.newThread && projectId === null}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => pick(step, index, true)}
              >
                <PencilIcon />
              </Button>
              <Button
                type="button"
                size="icon-micro"
                variant="ghost-muted"
                aria-label={gt`Save to To start: ${{ prompt: step.prompt }}`}
                disabled={projectId === null}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => void putOff(step, index)}
              >
                <ListPlusIcon />
              </Button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
