import type { DesignVariantRef } from "@t3tools/contracts";
import {
  type DesignRequest,
  designProgress,
  designVariantName,
  readDesignMessage,
} from "@t3tools/shared/designStudio";
import { type HtmlPick, htmlPickName } from "@t3tools/shared/htmlPick";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { composerDraftHasUserContent, useComposerDraftStore } from "~/composerDraftStore";
import { useComposerHandleContext } from "~/composerHandleContext";
import { useStableCallback } from "~/hooks/useStableCallback";

import { PAGE_ID, readVariantName } from "./designCanvasLayout";
import type { DesignComposer, DesignTarget } from "./designComposer";
import type { DesignThread } from "./useDesignThread";

export type DesignSelection = ReturnType<typeof useDesignSelection>;

/** Whether an agent turn may start now. */
export const canAskDesign = ({ agent, canOperate }: DesignThread) =>
  canOperate && (agent.type === "idle" || agent.type === "failed");

/**
 * What the user selected on the canvas. Their words in the conversation and the canvas's buttons
 * are both about it, and a button takes along what is written in the composer. With nothing
 * selected, words are a plain message.
 */
export function useDesignSelection(thread: DesignThread) {
  const gt = useGT();
  const composerRef = useComposerHandleContext();
  const { steps } = thread.design;
  const { rounds, picked, edits } = designProgress(steps);
  /** Holds until the next step, which decides again: a round selects nothing, all else the page. */
  const [chosen, setChosen] = useState<{ steps: number; ids: ReadonlyArray<string> }>();
  const [picking, setPicking] = useState(false);
  const [parts, setParts] = useState<ReadonlyArray<HtmlPick>>([]);
  /** Closed for the parts selected so far; they stay selected for the user's words. */
  const [controlsClosed, setControlsClosed] = useState(false);
  /** The button being pressed, while its request goes out through the composer. */
  const pressedRef = useRef<DesignRequest | null>(null);

  const selected =
    chosen?.steps === steps.length
      ? chosen.ids
      : picked !== null && steps.at(-1)?._tag !== "Round"
        ? [PAGE_ID]
        : [];
  const pageSelected = selected.includes(PAGE_ID);
  const variants = selected
    .flatMap((id) => readVariantName(id) ?? [])
    .toSorted((a, b) => a.round - b.round || a.letter.localeCompare(b.letter));
  const [first, second] = variants;
  /** The page came from this variant, so words about it are about the page. */
  const isPageSource = (variant: DesignVariantRef) =>
    picked?.round === variant.round && picked.letter === variant.letter;

  const clearParts = () => {
    setParts([]);
    setPicking(false);
  };
  const select = (ids: ReadonlyArray<string>) => {
    if (!ids.includes(PAGE_ID)) clearParts();
    setChosen({ steps: steps.length, ids });
  };
  const togglePart = (part: HtmlPick) =>
    setParts((current) => {
      const others = current.filter(({ selector }) => selector !== part.selector);
      return others.length < current.length ? others : [...current, part];
    });

  const canAsk = canAskDesign(thread);
  const clear = () => select([]);
  const changesPage = gt`Sending changes the page`;
  const target: DesignTarget | null = !canAsk
    ? null
    : pageSelected
      ? {
          request: { type: "edit", change: "words", parts },
          label: parts.length === 0 ? changesPage : gt`Only change`,
          parts: parts.map((part) => ({
            key: part.selector,
            name: htmlPickName(part),
            onRemove: () => togglePart(part),
          })),
          onClear: parts.length === 0 ? clear : clearParts,
        }
      : first === undefined
        ? null
        : second !== undefined
          ? {
              request: { type: "round", from: "mix", variants },
              label: gt`Sending mixes ${{ first: designVariantName(first) }} and ${{ second: designVariantName(second) }}`,
              onClear: clear,
            }
          : thread.canWrite
            ? {
                request: { type: "edit", change: "words" },
                label: isPageSource(first)
                  ? changesPage
                  : gt`Sending changes ${{ letter: designVariantName(first) }}`,
                onClear: clear,
              }
            : null;
  const placeholder = !canAsk
    ? null
    : rounds === 0
      ? gt`Anything else it should know`
      : target === null
        ? null
        : parts.length > 0
          ? gt`Say what to change in what you selected`
          : first === undefined || (second === undefined && isPageSource(first))
            ? gt`Say what to change in the page`
            : second !== undefined
              ? gt`Say how to mix ${{ first: designVariantName(first) }} and ${{ second: designVariantName(second) }}`
              : gt`Say what to change in ${{ letter: designVariantName(first) }}`;

  const beginTurn = useStableCallback((): ReturnType<DesignComposer["beginTurn"]> => {
    const pressed = pressedRef.current;
    const request = pressed ?? target?.request ?? null;
    if (request === null) return null;
    // Words about a variant are the first change to it, so it becomes the page before they go out.
    const variant =
      pressed === null &&
      request.type === "edit" &&
      !pageSelected &&
      first !== undefined &&
      !isPageSource(first)
        ? first
        : null;
    return async (words) => {
      const plain =
        pressed === null &&
        // A command, only attachments, or a step's own message sent once more.
        (words.trim() === "" || words.trimStart().startsWith("/") || readDesignMessage(words));
      if (plain) return { text: words, onSent: () => {} };
      if (variant !== null && !(await thread.pick(variant))) return null;
      const turn = thread.turn({ ...request, words });
      return {
        text: turn.text,
        onSent: () => {
          turn.onSent();
          clearParts();
        },
      };
    };
  });
  const composer: DesignComposer = { target, placeholder, beginTurn };

  return {
    composer,
    selected,
    pageSelected,
    /** The selected variants, oldest round first. */
    variants,
    /** The page came from the one selected variant, and changed since. */
    startsOver: first !== undefined && isPageSource(first) && edits > 0,
    isPageSource,
    clear,
    selectPage: () => select([PAGE_ID]),
    /** Up to two variants, or the page alone. */
    toggle: (id: string) =>
      select(
        selected.includes(id)
          ? selected.filter((other) => other !== id)
          : id === PAGE_ID
            ? [PAGE_ID]
            : [...selected.filter((other) => other !== PAGE_ID), id].slice(-2),
      ),
    selectOnly: (id: string) => select([id]),
    picking: picking && canAsk && pageSelected,
    setPicking,
    parts,
    controlsOpen: parts.length > 0 && !controlsClosed,
    closeControls: () => {
      setControlsClosed(true);
      composerRef?.current?.focusAtEnd();
    },
    pickPart: (part: HtmlPick) => {
      if (!parts.some(({ selector }) => selector === part.selector)) setControlsClosed(false);
      togglePart(part);
      composerRef?.current?.focusAtEnd();
    },
    /** Asks for a step the way the canvas's buttons do. */
    ask: async (request: DesignRequest) => {
      const draft = useComposerDraftStore.getState().getComposerDraft(thread.threadRef);
      const handle = composerRef?.current;
      if (
        handle &&
        draft &&
        composerDraftHasUserContent(draft) &&
        !draft.prompt.trimStart().startsWith("/")
      ) {
        pressedRef.current = request;
        handle.submit();
        pressedRef.current = null;
      } else if (await thread.request(request)) {
        clearParts();
      }
    },
  };
}
