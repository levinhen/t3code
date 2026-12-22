import { T } from "gt-react";
import { MessageSquareTextIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import type { DesignThread } from "./useDesignThread";

/** What the agent is doing, with the way out when it needs the user or stopped. */
function DesignAgentStatus(props: {
  readonly thread: DesignThread;
  /** Files the last step should have written and did not. */
  readonly missing: ReadonlyArray<string>;
  readonly onShowConversation: () => void;
}) {
  const { agent, canOperate, design, retry, stop } = props.thread;
  if (agent.type === "idle" && props.missing.length === 0) return null;
  const asked = design.steps.findLast((step) => step._tag === "Round" || step._tag === "Edit");
  const conversation = (
    <Button size="xs" variant="outline" onClick={props.onShowConversation}>
      <MessageSquareTextIcon />
      <T context="button: shows the thread behind a design page">Open conversation</T>
    </Button>
  );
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
          <Button size="xs" variant="ghost-muted" disabled={!canOperate} onClick={stop}>
            <T>Stop</T>
          </Button>
        </>
      ) : agent.type === "asking" ? (
        <>
          <span className="min-w-0 flex-1 text-foreground">
            <T>The agent needs an answer from you before it can go on.</T>
          </span>
          {conversation}
        </>
      ) : (
        <>
          <span className="min-w-0 flex-1 wrap-anywhere text-foreground">
            {agent.type === "failed" ? (
              agent.error
            ) : (
              <T>The agent stopped before this step was done.</T>
            )}
          </span>
          {props.missing.length === 0 ? null : (
            <Button
              size="xs"
              variant="outline"
              disabled={!canOperate}
              onClick={() => void retry(props.missing)}
            >
              <T>Try again</T>
            </Button>
          )}
          {conversation}
        </>
      )}
    </div>
  );
}

/** A step's bottom bar: the agent's state, the step's buttons, and the user's own words. */
export function DesignFooter(props: {
  readonly thread: DesignThread;
  readonly missing?: ReadonlyArray<string>;
  readonly onShowConversation: () => void;
  readonly words: string;
  readonly onWordsChange: (words: string) => void;
  readonly placeholder: string;
  readonly onSend: () => void;
  /** Lines up with a step that is a centered column of text. */
  readonly column?: boolean;
  readonly children: ReactNode;
}) {
  const canSend = canAskDesign(props.thread) && props.words.trim() !== "";
  return (
    <div
      className={cn(
        "shrink-0 border-t border-border/60",
        props.column && "scrollbar-gutter-both overflow-hidden",
      )}
    >
      <div
        className={cn(
          "flex flex-col gap-2 px-3 py-2.5",
          props.column && "mx-auto w-full max-w-2xl px-6",
        )}
      >
        <DesignAgentStatus
          thread={props.thread}
          missing={props.missing ?? []}
          onShowConversation={props.onShowConversation}
        />
        <div className="flex flex-wrap items-center gap-2">{props.children}</div>
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSend) props.onSend();
          }}
        >
          <Input
            aria-label={props.placeholder}
            placeholder={props.placeholder}
            value={props.words}
            onChange={(event) => props.onWordsChange(event.currentTarget.value)}
          />
          <Button type="submit" variant="outline" disabled={!canSend}>
            <T>Send</T>
          </Button>
        </form>
      </div>
    </div>
  );
}

/** Whether a button may start an agent turn now. */
export const canAskDesign = ({ agent, canOperate }: DesignThread) =>
  canOperate && (agent.type === "idle" || agent.type === "failed");
