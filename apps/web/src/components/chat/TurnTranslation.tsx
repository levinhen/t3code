import { useAtomValue } from "@effect/atom-react";
import type { RunId, ScopedThreadRef } from "@t3tools/contracts";
import { turnTranslationFailureMessage } from "@t3tools/client-runtime/state/turn-translation";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import { LanguagesIcon } from "lucide-react";
import { use } from "react";

import { cn } from "~/lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails } from "../../state/threads";
import { turnTranslation } from "../../state/turnTranslation";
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
  if (!permitted) return null;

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
  const ctx = use(TimelineRowCtx);
  const state = useAtomValue(turnTranslation.stateAtom(threadRef, runId));
  if (state.status !== "translated" || !state.shown) return null;
  return (
    <div className="mt-2 rounded-lg border border-border/70 px-3 py-2">
      <p className="mb-1 text-muted-foreground text-xs">
        {state.translator ? (
          <T>
            Translated by <Var>{state.translator}</Var>
          </T>
        ) : (
          <T>Translation</T>
        )}
      </p>
      <ChatMarkdown
        text={state.text}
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
