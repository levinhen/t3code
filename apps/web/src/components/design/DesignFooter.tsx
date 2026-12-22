import { T } from "gt-react";
import { MessageSquareTextIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import type { DesignThread } from "./useDesignThread";

/** What the agent is doing to the page, with the way on when it stopped or needs the user. */
function DesignAgentStatus(props: {
  readonly thread: DesignThread;
  /** Files the last step should have written and did not. */
  readonly missing: ReadonlyArray<string>;
  readonly onShowConversation: () => void;
}) {
  const { agent, canOperate, design, retry } = props.thread;
  if (agent.type === "idle" && props.missing.length === 0) return null;
  const asked = design.steps.findLast((step) => step._tag === "Round" || step._tag === "Edit");
  return (
    <div
      role="status"
      className="flex min-h-7 flex-wrap items-center gap-2 text-xs text-muted-foreground"
    >
      {agent.type === "working" ? (
        <>
          <Spinner size="sm" />
          <span className="min-w-0 flex-1">
            {asked === undefined ? (
              <T>Reading the brief and the project</T>
            ) : asked._tag === "Round" ? (
              <T>Making three pages</T>
            ) : (
              <T>Changing the page</T>
            )}
          </span>
        </>
      ) : (
        <>
          <span className="min-w-0 flex-1 wrap-anywhere text-foreground">
            {agent.type === "asking" ? (
              <T>The agent needs an answer from you before it can go on.</T>
            ) : agent.type === "failed" ? (
              agent.error
            ) : (
              <T>The agent stopped before this step was done.</T>
            )}
          </span>
          {agent.type === "asking" || props.missing.length === 0 ? null : (
            <Button
              size="xs"
              variant="outline"
              disabled={!canOperate}
              onClick={() => void retry(props.missing)}
            >
              <T>Try again</T>
            </Button>
          )}
          <Button
            size="xs"
            variant="outline"
            className="@4xl/design:hidden"
            onClick={props.onShowConversation}
          >
            <MessageSquareTextIcon />
            <T context="button: shows the thread behind a design page">Open conversation</T>
          </Button>
        </>
      )}
    </div>
  );
}

/** A step's bottom bar: ready-made requests, and the button that goes on. */
export function DesignFooter(props: {
  readonly thread: DesignThread;
  readonly missing?: ReadonlyArray<string>;
  /** Only where the conversation is not beside the page. */
  readonly onShowConversation: () => void;
  readonly next: {
    readonly label: string;
    readonly disabled: boolean;
    readonly busy?: boolean;
    readonly onClick?: () => void;
  };
  /** Lines up with a step that is a centered column of text. */
  readonly column?: boolean;
  readonly children?: ReactNode;
}) {
  const { next, column } = props;
  return (
    <div
      className={cn(
        "shrink-0 border-t border-border/60",
        column && "scrollbar-gutter-both overflow-hidden",
      )}
    >
      <div
        className={cn("flex flex-col gap-2 px-3 py-2.5", column && "mx-auto w-full max-w-2xl px-6")}
      >
        <DesignAgentStatus
          thread={props.thread}
          missing={props.missing ?? []}
          onShowConversation={props.onShowConversation}
        />
        <div className="flex flex-wrap items-center gap-2">
          {props.children}
          <Button
            size="sm"
            className="ml-auto"
            disabled={next.disabled}
            onClick={() => next.onClick?.()}
          >
            {next.busy ? <Spinner /> : null}
            {next.label}
          </Button>
        </div>
      </div>
    </div>
  );
}
