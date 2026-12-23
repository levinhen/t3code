import { useAtomValue } from "@effect/atom-react";
import { T, Var } from "gt-react";
import { MessageSquareTextIcon } from "lucide-react";
import type { ReactNode } from "react";

import { designEnvironment } from "~/state/designs";

import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import type { DesignThread } from "./useDesignThread";

/** What the agent is making right now, in a few words. */
export function DesignWork(props: {
  readonly thread: DesignThread;
  /** The name of the variant in a file; undefined for anything else. */
  readonly variantIn: (path: string) => string | undefined;
}) {
  const { design, screen, threadRef } = props.thread;
  const writing = useAtomValue(
    designEnvironment.threadDraftsAtom(threadRef),
    (drafts) => Object.entries(drafts).find(([, { state }]) => state === "writing")?.[0] ?? null,
  );
  const asked = design.steps.findLast((step) => step._tag === "Round" || step._tag === "Edit");
  const variant = writing === null ? undefined : props.variantIn(writing);
  if (variant !== undefined) {
    return (
      <T>
        Writing <Var name="variant">{variant}</Var>
      </T>
    );
  }
  if (asked === undefined) {
    return screen === null ? <T>Reading the brief and the project</T> : <T>Making the page</T>;
  }
  return asked._tag === "Round" ? <T>Making three pages</T> : <T>Changing the page</T>;
}

/** Says at the top of the canvas where the design stands. */
export function CanvasNotice({ children }: { readonly children: ReactNode }) {
  return (
    <div
      role="status"
      className="absolute top-2 left-1/2 z-5 flex w-max max-w-[min(36rem,calc(100%-1rem))] -translate-x-1/2 flex-wrap items-center gap-2 rounded-lg border bg-popover px-3 py-1.5 text-xs text-muted-foreground shadow-xs"
    >
      {children}
    </div>
  );
}

/** Only where the conversation is not beside the canvas. */
export function ShowConversationButton({ onClick }: { readonly onClick: () => void }) {
  return (
    <Button size="xs" variant="outline" className="@4xl/design:hidden" onClick={onClick}>
      <MessageSquareTextIcon />
      <T context="button: shows the thread behind a design page">Open conversation</T>
    </Button>
  );
}

/** What the agent is doing to the pages, with the way on when it stopped or needs the user. */
export function DesignStatus(props: {
  readonly thread: DesignThread;
  /** Files the last round should have written and did not. */
  readonly missing: ReadonlyArray<string>;
  /** The name of the variant in a file; undefined for anything else. */
  readonly variantIn: (path: string) => string | undefined;
  readonly onShowConversation: () => void;
}) {
  const { missing } = props;
  const { agent, canOperate, retry } = props.thread;
  if (agent.type === "idle" && missing.length === 0) return null;
  return (
    <CanvasNotice>
      {agent.type === "working" ? (
        <>
          <Spinner size="sm" />
          <DesignWork thread={props.thread} variantIn={props.variantIn} />
        </>
      ) : (
        <>
          <span className="line-clamp-3 min-w-0 wrap-anywhere text-foreground">
            {agent.type === "asking" ? (
              <T>The agent needs an answer from you before it can go on.</T>
            ) : agent.type === "failed" ? (
              agent.error
            ) : (
              <T>The agent stopped before this step was done.</T>
            )}
          </span>
          {agent.type === "asking" || missing.length === 0 ? null : (
            <Button
              size="xs"
              variant="outline"
              disabled={!canOperate}
              onClick={() => void retry(missing)}
            >
              <T>Try again</T>
            </Button>
          )}
          <ShowConversationButton onClick={props.onShowConversation} />
        </>
      )}
    </CanvasNotice>
  );
}
