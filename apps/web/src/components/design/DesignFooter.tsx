import { T, useGT } from "gt-react";
import { MessageSquareTextIcon, XIcon } from "lucide-react";
import type { ReactNode, Ref } from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";

import { ContextChip, ContextChipAction, ContextChipLabel } from "../ContextChip";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon } from "../ui/input-group";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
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

/**
 * A step's bottom bar: one box that holds what the user selected, their words, and the buttons.
 * All of them act on the same selection, and `next` says what sending does.
 */
export function DesignFooter(props: {
  readonly thread: DesignThread;
  readonly missing?: ReadonlyArray<string>;
  readonly onShowConversation: () => void;
  /** What the words and buttons are about; nothing for the step as a whole. */
  readonly selection?: ReadonlyArray<DesignSelectionItem>;
  /** Holds the selection's row while it is empty, so the first one does not move the page. */
  readonly selectionHint?: string;
  readonly placeholder: string;
  readonly next: {
    readonly label: string;
    readonly disabled: boolean;
    readonly busy?: boolean;
    readonly onClick?: () => void;
  };
  readonly inputRef?: Ref<HTMLTextAreaElement>;
  /** Lines up with a step that is a centered column of text. */
  readonly column?: boolean;
  /** Ready-made requests, and ways to select. */
  readonly children?: ReactNode;
}) {
  const { thread, next, selection = [], selectionHint, placeholder, inputRef, column } = props;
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
          thread={thread}
          missing={props.missing ?? []}
          onShowConversation={props.onShowConversation}
        />
        <InputGroup>
          {selection.length === 0 && selectionHint === undefined ? null : (
            <InputGroupAddon align="block-start" className="min-h-8 flex-wrap">
              {selection.length === 0 ? (
                <span className="text-xs text-muted-foreground">{selectionHint}</span>
              ) : null}
              {selection.map((item) => (
                <DesignSelectionChip key={item.key} item={item} />
              ))}
            </InputGroupAddon>
          )}
          <Textarea
            unstyled
            rows={1}
            ref={inputRef}
            aria-label={placeholder}
            placeholder={placeholder}
            value={thread.words}
            onChange={(event) => thread.setWords(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey) return;
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              event.preventDefault();
              if (hasDesignWords(thread) && !next.disabled) next.onClick?.();
            }}
          />
          <InputGroupAddon align="block-end" className="flex-wrap">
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
          </InputGroupAddon>
        </InputGroup>
      </div>
    </div>
  );
}

export interface DesignSelectionItem {
  readonly key: string;
  readonly label: string;
  readonly onRemove: () => void;
}

function DesignSelectionChip({ item }: { readonly item: DesignSelectionItem }) {
  const { label, onRemove } = item;
  const gt = useGT();
  return (
    <ContextChip kind="element" className="min-w-0 text-xs">
      <ContextChipLabel className="max-w-64" dir={textDirection(label)}>
        {label}
      </ContextChipLabel>
      <ContextChipAction aria-label={gt`Deselect ${{ name: label }}`} onClick={onRemove}>
        <XIcon />
      </ContextChipAction>
    </ContextChip>
  );
}

export const hasDesignWords = ({ words }: DesignThread) => words.trim() !== "";

/** Whether a button may start an agent turn now. */
export const canAskDesign = ({ agent, canOperate }: DesignThread) =>
  canOperate && (agent.type === "idle" || agent.type === "failed");
