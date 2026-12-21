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
  ListOrderedIcon,
  ListPlusIcon,
  SquarePenIcon,
  TextCursorInputIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { cn } from "~/lib/utils";
import { useBacklogActions } from "../status/StatusBacklog";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { stackedThreadToast, toastManager } from "../ui/toast";

/** The same-thread step the draft holds unedited, after Tab put it there. */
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

/** Several picked steps go into the composer as one numbered message. */
function joinPickedSteps(prompts: ReadonlyArray<string>) {
  return prompts.length === 1 ? prompts[0]! : prompts.map((p, n) => `${n + 1}. ${p}`).join("\n");
}

/**
 * The next steps an agent offered (`suggest_next_steps`), drawn at the end of the timeline under
 * the turn that offered them. A step sends at once. Ticking steps picks several, in order, to
 * queue one after another or to put in the composer together. A new-thread step opens a new
 * thread with the step in its composer.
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
  /** Puts text in the composer to change before sending. */
  readonly onFill: (text: string) => void;
  /** Sends the prompts one after another; absent where the composer cannot queue. */
  readonly onQueue?: (prompts: ReadonlyArray<string>) => Promise<boolean>;
  readonly onDismiss: () => void;
  readonly onActivity: (activity: NextStepActivity, step?: number) => void;
}) {
  const gt = useGT();
  const newThread = useNewThreadHandler();
  const navigate = useNavigate();
  const backlog = useBacklogActions();
  const { steps, environmentId, projectId, taskGroupId } = props;
  const { onSend, onFill, onQueue, onDismiss, onActivity } = props;
  // Indices of the ticked steps, in the order they were ticked.
  const [picked, setPicked] = useState<ReadonlyArray<number>>([]);
  const [queueing, setQueueing] = useState(false);
  const picking = picked.length > 0;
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
  const pick = (step: OrchestrationV2NextStep, index: number) => {
    if (step.newThread) return startInNewThread(step, index);
    onActivity("sent", index);
    onSend(step.prompt);
  };
  const toggle = (index: number) =>
    setPicked((current) =>
      current.includes(index) ? current.filter((at) => at !== index) : [...current, index],
    );
  const pickedPrompts = () => picked.map((index) => steps[index]!.prompt);
  const fillPicked = () => {
    for (const index of picked) onActivity("filled", index);
    onFill(joinPickedSteps(pickedPrompts()));
  };
  const queuePicked = async () => {
    if (onQueue === undefined) return;
    // Logged first: once the first step starts its run, this card and its offer go away.
    for (const index of picked) onActivity("queued", index);
    setQueueing(true);
    const queued = await onQueue(pickedPrompts());
    if (!queued) setQueueing(false);
  };
  return (
    <section
      aria-label={gt`Suggested next steps`}
      data-next-steps-card
      className="mt-1 mb-3 flex min-w-0 flex-col gap-1 rounded-xl border border-border/60 bg-card p-1.5 motion-safe:animate-step-in"
    >
      <div className="flex h-5 items-center gap-1.5 ps-2 text-xs text-muted-foreground">
        <LightbulbIcon className="size-3.5 shrink-0 text-icon-muted" aria-hidden />
        <span className="min-w-0 flex-1 truncate">
          {picking
            ? gt`${{ count: picked.length }} selected`
            : steps.length === 1
              ? gt`Next step`
              : gt`Next steps`}
        </span>
        {picking ? (
          <>
            {onQueue ? (
              <Button
                type="button"
                size="micro"
                variant="ghost"
                disabled={queueing}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => void queuePicked()}
              >
                <ListOrderedIcon />
                {gt`Queue in order`}
              </Button>
            ) : null}
            <Button
              type="button"
              size="micro"
              variant="ghost"
              disabled={queueing}
              onPointerDown={(event) => event.preventDefault()}
              onClick={fillPicked}
            >
              <TextCursorInputIcon />
              {gt`Fill in`}
            </Button>
          </>
        ) : null}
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
        {steps.map((step, index) => {
          const order = picked.indexOf(index);
          const toggles = picking && !step.newThread;
          return (
            // The server drops repeated prompts. The h-5 slots match the text's line box, so icons
            // and hints stay on the first line of a two-line step.
            <li
              key={step.prompt}
              data-next-step={index}
              data-filled={index === props.filledIndex ? "" : undefined}
              data-picked={order === -1 ? undefined : ""}
              className="group/step flex min-w-0 items-start rounded-md text-foreground/80 transition-colors duration-150 hover:bg-accent hover:text-foreground data-filled:bg-accent data-filled:text-foreground data-picked:text-foreground"
            >
              {step.newThread ? (
                <span
                  aria-hidden
                  className="flex h-8 shrink-0 items-center ps-2 pe-2.5 text-icon-muted transition-colors group-hover/step:text-foreground/70 [&_svg]:size-3.5"
                >
                  <SquarePenIcon />
                </span>
              ) : (
                // The arrow turns into a tick box under the pointer, and every row shows one while
                // any is ticked; touch screens always show them.
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={order !== -1}
                  aria-label={gt`Pick: ${{ prompt: step.prompt }}`}
                  className="flex shrink-0 cursor-pointer rounded-md py-1.5 ps-2 pe-2.5 text-icon-muted outline-none transition-colors group-hover/step:text-foreground/70 group-data-filled/step:text-foreground/70 focus-visible:ring-1 focus-visible:ring-primary/25 focus-visible:ring-inset"
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => toggle(index)}
                >
                  <span className="flex h-5 items-center">
                    {order !== -1 ? (
                      <span className="flex size-3.5 items-center justify-center rounded-sm bg-primary text-3xs leading-none font-medium text-primary-foreground tabular-nums">
                        {order + 1}
                      </span>
                    ) : (
                      <>
                        <CornerDownRightIcon
                          className={cn(
                            "size-3.5",
                            picking ? "hidden" : "group-hover/step:hidden pointer-coarse:hidden",
                          )}
                        />
                        <span
                          className={cn(
                            "size-3.5 rounded-sm border border-current",
                            picking
                              ? "block"
                              : "hidden group-hover/step:block pointer-coarse:block",
                          )}
                        />
                      </>
                    )}
                  </span>
                </button>
              )}
              <button
                type="button"
                className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 rounded-md py-1.5 pe-1 text-left text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary/25 focus-visible:ring-inset disabled:cursor-default disabled:opacity-60"
                aria-label={
                  toggles
                    ? gt`Pick: ${{ prompt: step.prompt }}`
                    : step.newThread
                      ? gt`Start in a new thread: ${{ prompt: step.prompt }}`
                      : gt`Send: ${{ prompt: step.prompt }}`
                }
                disabled={step.newThread && projectId === null}
                // Keeps focus in the composer, where Tab and Escape still work.
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => (toggles ? toggle(index) : pick(step, index))}
              >
                <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{step.prompt}</span>
                {step.newThread ? (
                  <span className="flex h-5 shrink-0 items-center text-xs text-muted-foreground">
                    {gt`New thread`}
                  </span>
                ) : null}
                {index === props.tabIndex && !picking ? (
                  <span className="flex h-5 shrink-0 items-center">
                    <Kbd>Tab</Kbd>
                  </span>
                ) : null}
              </button>
              {/* Shown on hover so a button on every row doesn't crowd the card; touch screens always show it. */}
              <span className="me-1 mt-1.5 flex shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover/step:opacity-100 group-data-filled/step:opacity-100 pointer-coarse:opacity-100">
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
          );
        })}
      </ul>
    </section>
  );
}
