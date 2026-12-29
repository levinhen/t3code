import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ResponseContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ForwardIcon, SquarePenIcon } from "lucide-react";
import { use } from "react";
import { create } from "zustand";

import { formatAssistantCitationForComposer } from "~/composer-logic";
import { useComposerDraftStore, type ComposerThreadTarget } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { captureAssistantMessageOpening } from "~/lib/assistantTextSelection";
import { responseContextRecord } from "~/lib/composerContextRecords";
import { recordBehavior } from "~/state/behaviorLog";
import { readResponseSubagents, readThreadShell } from "~/state/entities";

import type { ChatMessage } from "../../types";
import { ThreadLinkPicker } from "../ThreadLinkPicker";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TimelineRowCtx } from "./timelineRowContext";

/** What goes to another thread's composer: an excerpt to quote, or a whole response to point at. */
export type QuotePayload =
  | { readonly kind: "citation"; readonly citation: AssistantCitation }
  | { readonly kind: "response"; readonly response: ResponseContextRecord };

function quoteSource(payload: QuotePayload): ScopedThreadRef {
  const { environmentId, threadId } =
    payload.kind === "citation" ? payload.citation : payload.response.citation;
  return scopeThreadRef(environmentId, threadId);
}

const recordQuoteInserted = (payload: QuotePayload, to: "new_thread" | "thread") =>
  recordBehavior("quote_elsewhere.inserted", {
    thread: quoteSource(payload),
    data:
      payload.kind === "response"
        ? { kind: "forward_response", to }
        : { kind: to === "new_thread" ? "new_thread" : "quote_in_thread" },
  });

/** Adds the quote to the end of the target's draft, after any text the user already has there. */
export function deliverQuote(target: ComposerThreadTarget, payload: QuotePayload) {
  const drafts = useComposerDraftStore.getState();
  if (payload.kind === "response") {
    drafts.setReplyTo(target, payload.response);
    return;
  }
  const quote = formatAssistantCitationForComposer(payload.citation, payload.citation.comment);
  const prompt = drafts.getComposerDraft(target)?.prompt ?? "";
  drafts.setPrompt(target, prompt.trim() ? `${prompt.trimEnd()}\n\n${quote}` : quote);
}

const usePicker = create<{ payload: QuotePayload | null }>(() => ({ payload: null }));

export function useQuoteElsewhere() {
  const navigate = useNavigate();
  const newThread = useNewThreadHandler();
  return {
    /** A new thread in the source's project and task group, its composer holding the quote. */
    toNewThread: async (payload: QuotePayload) => {
      const source = readThreadShell(quoteSource(payload));
      if (!source) return false;
      const created = await newThread(
        scopeProjectRef(source.environmentId, source.projectId),
        source.taskGroupId ? { taskGroupId: source.taskGroupId } : undefined,
      );
      if (!created) return false;
      deliverQuote(created.draftId, payload);
      recordQuoteInserted(payload, "new_thread");
      return true;
    },
    toThread: (payload: QuotePayload, target: ScopedThreadRef) => {
      deliverQuote(target, payload);
      recordQuoteInserted(payload, "thread");
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: target.environmentId, threadId: target.threadId },
      });
    },
    pickThread: (payload: QuotePayload) => usePicker.setState({ payload }),
  };
}

export function QuoteElsewhereDialogHost() {
  const payload = usePicker((state) => state.payload);
  const { toThread } = useQuoteElsewhere();
  if (!payload) return null;
  const source = quoteSource(payload);
  const close = () => usePicker.setState({ payload: null });
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      <DialogPopup className="max-w-md" showCloseButton={false}>
        <DialogTitle className="sr-only">
          <T>Quote in another thread</T>
        </DialogTitle>
        <ThreadLinkPicker
          environmentId={source.environmentId}
          pending={false}
          isLinked={() => false}
          onSelect={(threadId) => {
            close();
            toThread(payload, scopeThreadRef(source.environmentId, threadId));
          }}
        />
      </DialogPopup>
    </Dialog>
  );
}

/** Sends a whole response to a new thread or a picked one, as the reply button does here. */
export function AssistantQuoteElsewhereButton({
  message,
  itemId,
}: {
  message: ChatMessage;
  itemId: TurnItemId;
}) {
  const { threadRef } = use(TimelineRowCtx);
  const gt = useGT();
  const quoteElsewhere = useQuoteElsewhere();
  if (!threadRef || !message.text.trim()) return null;

  const payload = (): QuotePayload | null => {
    // The meta row can sit below trailing tool rows, so the message may be virtualized away.
    const source = [
      ...document.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
    ].find(
      (element) =>
        element.dataset.assistantCitationSource === message.id &&
        element.dataset.assistantCitationThread === threadRef.threadId &&
        element.dataset.assistantCitationEnvironment === threadRef.environmentId,
    );
    const opening = captureAssistantMessageOpening(source ?? null, message.text);
    if (!opening) return null;
    return {
      kind: "response",
      response: responseContextRecord({
        citation: { version: 1, ...threadRef, messageId: message.id, ...opening },
        itemId,
        subagents: readResponseSubagents(threadRef, itemId),
      }),
    };
  };
  const send = (target: "new-thread" | "thread") => {
    const built = payload();
    if (!built) return;
    if (target === "new-thread") void quoteElsewhere.toNewThread(built);
    else quoteElsewhere.pickThread(built);
  };

  return (
    <Menu>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                aria-label={gt`Send this response to another thread`}
              />
            }
          />
        }
        label={
          <>
            <T>Send this response to another thread</T>
          </>
        }
      >
        <ForwardIcon className="size-3" />
      </SharedTooltipTrigger>
      <MenuPopup align="start">
        <MenuItem onClick={() => send("new-thread")}>
          <SquarePenIcon />
          <T>New thread</T>
        </MenuItem>
        <MenuItem onClick={() => send("thread")}>
          <ForwardIcon />
          <T context="menu item that opens a thread picker">Thread…</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
