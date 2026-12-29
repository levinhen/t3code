import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Design, DesignStep, DesignVariantRef } from "@t3tools/contracts/designs";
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
import type { DesignComposer, DesignSubmission, DesignTarget } from "./designComposer";
import type { DesignThread } from "./useDesignThread";

export type DesignSelection = ReturnType<typeof useDesignSelection>;

/** Whether an agent turn may start now. */
export const canAskDesign = ({ agent, canOperate }: DesignThread) =>
  canOperate && (agent.type === "idle" || agent.type === "failed");

const NO_STEPS: ReadonlyArray<DesignStep> = [];
const NOTHING: ReadonlyArray<string> = [];

/**
 * What the user selected on the canvas. Their words in the conversation and the canvas's buttons
 * are both about it, and a button takes along what is written in the composer. With nothing
 * selected, words are a plain message. On a board `thread` is the screen the user works on, or
 * null for none.
 */
export function useDesignSelection(thread: DesignThread | null) {
  const gt = useGT();
  const composerRef = useComposerHandleContext();
  const steps = thread?.design.steps ?? NO_STEPS;
  const screen = thread?.screen ?? null;
  const { rounds, picked, edits } = designProgress(steps);
  /** Holds until the next step, which decides again: what moves drafts selects nothing, all else the page. */
  const [chosen, setChosen] = useState<{
    readonly threadId: ThreadId;
    readonly steps: number;
    readonly ids: ReadonlyArray<string>;
  }>();
  const [picking, setPicking] = useState(false);
  /** Dragging draws a box around pages rather than moving the canvas, and every click adds one. */
  const [boxing, setBoxing] = useState(false);
  const [parts, setParts] = useState<ReadonlyArray<HtmlPick>>([]);
  /** Closed for the parts selected so far; they stay selected for the user's words. */
  const [controlsClosed, setControlsClosed] = useState(false);
  /** The button being pressed, while its request goes out through the composer. */
  const pressedRef = useRef<DesignRequest | null>(null);

  const selected =
    thread === null
      ? NOTHING
      : chosen?.threadId === thread.design.threadId && chosen.steps === steps.length
        ? chosen.ids
        : // A board's screen has its page from the start.
          (picked !== null || screen !== null) &&
            steps.at(-1)?._tag !== "Round" &&
            steps.at(-1)?._tag !== "SetAside"
          ? [PAGE_ID]
          : NOTHING;
  const pageSelected = selected.includes(PAGE_ID);
  const variants = selected
    .flatMap((id) => readVariantName(id) ?? [])
    .toSorted((a, b) => a.round - b.round || a.letter.localeCompare(b.letter));
  const [first, second] = variants;
  /** Too many for an agent's request; they can only be set aside or put back. */
  const many = variants.length > 2;
  /** The page came from this variant, so words about it are about the page. */
  const isPageSource = (variant: DesignVariantRef) =>
    picked?.round === variant.round && picked.letter === variant.letter;

  const clearParts = () => {
    setParts([]);
    setPicking(false);
  };
  const selectIn = (design: Design, ids: ReadonlyArray<string>) => {
    if (design.threadId !== thread?.design.threadId || !ids.includes(PAGE_ID)) clearParts();
    setChosen({ threadId: design.threadId, steps: design.steps.length, ids });
  };
  const select = (ids: ReadonlyArray<string>) => {
    if (thread !== null) selectIn(thread.design, ids);
  };
  const togglePart = (part: HtmlPick) =>
    setParts((current) => {
      const others = current.filter(({ selector }) => selector !== part.selector);
      return others.length < current.length ? others : [...current, part];
    });

  const canAsk = thread !== null && canAskDesign(thread);
  const clear = () => select([]);
  const changesPage = gt`Sending changes the page`;
  const target: DesignTarget | null = !canAsk
    ? screen === null || selected.length === 0 || !thread?.canOperate
      ? null
      : { request: null, label: gt`Sending goes to the agent at work on it`, onClear: clear }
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
      : first === undefined || many
        ? null
        : second !== undefined
          ? {
              request: { type: "round", from: "mix", variants },
              label: gt`Sending mixes ${{ first: designVariantName(first) }} and ${{ second: designVariantName(second) }}`,
              onClear: clear,
            }
          : thread?.canWrite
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
    : rounds === 0 && screen === null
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

  const begin = useStableCallback((draft: string): DesignSubmission | null => {
    const pressed = pressedRef.current;
    const request = pressed ?? target?.request ?? null;
    if (thread === null || (pressed === null && target === null)) return null;
    // A command is for the thread the composer belongs to.
    if (draft.trimStart().startsWith("/")) return null;
    // Words about a variant are the first change to it, so it becomes the page before they go out.
    const variant =
      pressed === null &&
      request?.type === "edit" &&
      !pageSelected &&
      first !== undefined &&
      !isPageSource(first)
        ? first
        : null;
    return {
      to: thread.to,
      prepare: async (words) => {
        const plain =
          request === null ||
          (pressed === null &&
            // A command, only attachments, or a step's own message sent once more.
            (words.trim() === "" ||
              words.trimStart().startsWith("/") ||
              readDesignMessage(words) !== null));
        if (plain) return { text: thread.address(words), onSent: () => {} };
        if (variant !== null && !(await thread.pick(variant))) return null;
        const turn = thread.turn({ ...request, words });
        return {
          text: turn.text,
          onSent: () => {
            turn.onSent();
            clearParts();
          },
        };
      },
    };
  });
  const composer: DesignComposer = {
    // The composer sits beside every screen, so it also says which one this is about.
    target:
      target === null || screen === null
        ? target
        : {
            ...target,
            label: [screen.name, ...(target.label === null ? [] : [target.label])].join(" · "),
          },
    placeholder,
    begin,
  };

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
    /** Of another screen of the board, which becomes the one the user works on. */
    selectIn,
    selectPage: () => select([PAGE_ID]),
    many,
    /** Up to two variants, the most that can be mixed, or the page alone; any number once there are more. */
    toggle: (id: string) => {
      const others = selected.filter((other) => other !== id && other !== PAGE_ID);
      if (selected.includes(id)) select(others);
      else if (id === PAGE_ID) select([PAGE_ID]);
      else select(boxing || many ? [...others, id] : [...others, id].slice(-2));
    },
    selectOnly: (id: string) => {
      setBoxing(false);
      select([id]);
    },
    /** A round's pages as one. */
    toggleAll: (ids: ReadonlyArray<string>) => {
      const others = selected.filter((other) => other !== PAGE_ID && !ids.includes(other));
      if (ids.every((id) => selected.includes(id))) select(others);
      else select(boxing || many ? [...others, ...ids] : ids);
    },
    /** What a box was drawn around joins what is selected. */
    add: (ids: ReadonlyArray<string>) =>
      select([...new Set([...selected.filter((other) => other !== PAGE_ID), ...ids])]),
    boxing,
    setBoxing,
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
      if (thread === null) return;
      const draft = useComposerDraftStore.getState().getComposerDraft(thread.hostRef);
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
