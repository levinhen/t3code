import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  turnTranslationFailureMessage,
  turnTranslationFailureReason,
  userInputTranslationTexts,
} from "@t3tools/client-runtime/state/turn-translation";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isWrittenIn } from "@t3tools/contracts/turnTranslation";
import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import { LanguagesIcon } from "lucide-react";
import { use, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails } from "../../state/threads";
import { threadAutoTranslateAtom, turnTranslation } from "../../state/turnTranslation";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { TimelineRowCtx } from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL } from "./TimelineRowParts";

/** Translates everything the agent wrote in the turn, then shows or hides that translation. */
export function TurnTranslateButton({ runId }: { readonly runId: RunId | null }) {
  const { threadRef } = use(TimelineRowCtx);
  if (!threadRef || runId === null) return null;
  return <TurnTranslateButtonInner threadRef={threadRef} runId={runId} />;
}

function TurnTranslateButtonInner({
  threadRef,
  runId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly runId: RunId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const permitted = useAtomValue(turnTranslation.translate.permissionAtom(threadRef.environmentId));
  const state = useAtomValue(turnTranslation.stateAtom(threadRef, runId));
  const automatic = useAtomValue(threadAutoTranslateAtom(scopedThreadKey(threadRef)));
  if (!permitted || automatic) return null;

  const label =
    state.status === "translated"
      ? state.shown
        ? gt`Hide translation`
        : gt`Show translation`
      : state.status === "translating"
        ? gt`Translating…`
        : gt`Translate this turn`;
  const translate = async () => {
    const outcome = await turnTranslation.toggle(appAtomRegistry, {
      ref: threadRef,
      runId,
      targetLocale: locale,
      items: appAtomRegistry.get(environmentThreadDetails.visibleTurnItemsAtom(threadRef)),
    });
    if (outcome) {
      toastManager.add({
        type: "error",
        title: gt`Could not translate this turn`,
        description: turnTranslationFailureMessage(outcome.failure, messages),
      });
    }
  };

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={state.status === "translating"}
          aria-pressed={state.status === "translated" && state.shown}
          onClick={() => void translate()}
          aria-label={label}
        />
      }
      label={label}
    >
      <LanguagesIcon
        className={cn("size-3", state.status === "translating" && "motion-safe:animate-pulse")}
      />
    </SharedTooltipTrigger>
  );
}

export function TurnTranslationBlock({ runId }: { readonly runId: RunId | null }) {
  const { threadRef } = use(TimelineRowCtx);
  if (!threadRef || runId === null) return null;
  return <TurnTranslationBlockInner threadRef={threadRef} runId={runId} />;
}

function TurnTranslationBlockInner({
  threadRef,
  runId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly runId: RunId;
}) {
  const state = useAtomValue(turnTranslation.stateAtom(threadRef, runId));
  const automatic = useAtomValue(threadAutoTranslateAtom(scopedThreadKey(threadRef)));
  if (state.status !== "translated" || !state.shown || automatic) return null;
  return (
    <TranslationCard
      threadRef={threadRef}
      heading={<TranslatedByHeading translator={state.translator} />}
      text={state.text}
    />
  );
}

/** In a thread that translates as it goes, the translation of one finished agent message. */
export function MessageTranslation({ text }: { readonly text: string }) {
  const { threadRef } = use(TimelineRowCtx);
  if (!threadRef || text.trim().length === 0) return null;
  return <MessageTranslationGate threadRef={threadRef} text={text} />;
}

function MessageTranslationGate({
  threadRef,
  text,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly text: string;
}) {
  const locale = useLocale();
  const automatic = useAtomValue(threadAutoTranslateAtom(scopedThreadKey(threadRef)));
  const permitted = useAtomValue(turnTranslation.translate.permissionAtom(threadRef.environmentId));
  if (!automatic || !permitted || isWrittenIn(text, locale)) return null;
  return <MessageTranslationResult threadRef={threadRef} text={text} locale={locale} />;
}

function MessageTranslationResult({
  threadRef,
  text,
  locale,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly text: string;
  readonly locale: string;
}) {
  const messages = useMessages();
  const atom = turnTranslation.messageAtom(threadRef.environmentId, locale, text);
  const result = useAtomValue(atom);
  const retry = useAtomRefresh(atom);
  if (AsyncResult.isSuccess(result)) {
    return (
      <TranslationCard
        threadRef={threadRef}
        heading={<TranslatedByHeading translator={result.value.translator} />}
        text={result.value.text}
      />
    );
  }
  if (AsyncResult.isFailure(result) && !result.waiting) {
    return (
      <div className="mt-2 flex items-center gap-2 text-muted-foreground text-xs">
        <LanguagesIcon className="size-3 shrink-0" />
        <span className="min-w-0">
          <T>Could not translate this message:</T>{" "}
          {turnTranslationFailureMessage(Cause.squash(result.cause), messages)}
        </span>
        <Button type="button" size="xs" variant="ghost" onClick={retry}>
          <T>Retry</T>
        </Button>
      </div>
    );
  }
  return (
    <p className="mt-2 flex items-center gap-2 text-muted-foreground text-xs">
      <LanguagesIcon className="size-3 shrink-0" />
      <T>Translating…</T>
    </p>
  );
}

function TranslatedByHeading({ translator }: { readonly translator: string | undefined }) {
  return translator ? (
    <T>
      Translated by <Var>{translator}</Var>
    </T>
  ) : (
    <T>Translation</T>
  );
}

function TranslationCard({
  threadRef,
  heading,
  text,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly heading: ReactNode;
  readonly text: string;
}) {
  const ctx = use(TimelineRowCtx);
  return (
    <div className="mt-2 rounded-lg border border-border/70 px-3 py-2">
      <p className="mb-1 text-muted-foreground text-xs">{heading}</p>
      <ChatMarkdown
        text={text}
        cwd={ctx.markdownCwd}
        threadRef={threadRef}
        skills={ctx.skills}
        headingLevelOffset={MESSAGE_HEADING_LEVEL}
        onRunShellCommand={ctx.onRunShellCommand}
        onImageExpand={ctx.onImageExpand}
      />
    </div>
  );
}

/**
 * A question card's wording in the UI language, shown in place of the agent's. Offered unless the
 * questions already read in that language; on from the start in threads that translate as they go.
 */
export function useUserInputTranslation(
  threadRef: ScopedThreadRef,
  questions: ReadonlyArray<ThreadUserInputQuestion>,
) {
  const locale = useLocale();
  const permitted = useAtomValue(turnTranslation.translate.permissionAtom(threadRef.environmentId));
  const automatic = useAtomValue(threadAutoTranslateAtom(scopedThreadKey(threadRef)));
  const [chosen, setChosen] = useState<boolean | null>(null);
  const texts = userInputTranslationTexts(questions);
  const offered = permitted && texts.length > 0 && !isWrittenIn(texts.join("\n\n"), locale);
  const shown = offered && (chosen ?? automatic);
  const atom = turnTranslation.userInputAtom(threadRef.environmentId, locale, shown ? texts : []);
  const result = useAtomValue(atom);
  const retry = useAtomRefresh(atom);
  const translated = AsyncResult.isSuccess(result) ? result.value : undefined;
  return {
    offered,
    shown,
    toggle: () => setChosen(!shown),
    retry,
    translator: translated?.translator,
    failure:
      shown && AsyncResult.isFailure(result) && !result.waiting
        ? { reason: turnTranslationFailureReason(Cause.squash(result.cause)) }
        : undefined,
    pending: shown && translated === undefined && !AsyncResult.isFailure(result),
    /** The text as the card shows it: translated while the translation is on and ready. */
    text: (original: string) => translated?.translations.get(original.trim()) ?? original,
  };
}

export type UserInputTranslationState = ReturnType<typeof useUserInputTranslation>;

/** Sits in the question card's header row, which is itself a button. */
export function UserInputTranslateButton({
  translation,
}: {
  readonly translation: UserInputTranslationState;
}) {
  const gt = useGT();
  if (!translation.offered) return null;
  const label = translation.shown ? gt`Show the original question` : gt`Translate the question`;
  const toggle = (event: MouseEvent | KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    translation.toggle();
  };
  return (
    <Button
      render={<span role="button" tabIndex={0} />}
      size="icon-xs"
      variant="ghost"
      aria-pressed={translation.shown}
      aria-label={label}
      title={label}
      data-pending-user-input-translate
      onClick={toggle}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") toggle(event);
      }}
    >
      <LanguagesIcon
        className={cn(
          "size-3.5",
          translation.shown && "text-primary",
          translation.pending && "motion-safe:animate-pulse",
        )}
      />
    </Button>
  );
}

export function UserInputTranslationStatus({
  translation,
}: {
  readonly translation: UserInputTranslationState;
}) {
  if (!translation.shown) return null;
  return (
    <div className="mt-1 flex min-h-6 items-center gap-1.5 text-2xs text-muted-foreground">
      <LanguagesIcon className="size-3 shrink-0" />
      {translation.failure ? (
        <>
          <span className="min-w-0">
            <T>Could not translate this question.</T> {translation.failure.reason}
          </span>
          <Button type="button" size="xs" variant="ghost" onClick={translation.retry}>
            <T>Retry</T>
          </Button>
        </>
      ) : translation.pending ? (
        <T>Translating…</T>
      ) : (
        <TranslatedByHeading translator={translation.translator} />
      )}
    </div>
  );
}
