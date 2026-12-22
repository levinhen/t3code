import {
  DESIGN_LETTERS,
  type DesignRequest,
  type DesignStage,
  designProgress,
  readDesignMessage,
} from "@t3tools/shared/designStudio";
import { type HtmlPick, htmlPickName } from "@t3tools/shared/htmlPick";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { composerDraftHasUserContent, useComposerDraftStore } from "~/composerDraftStore";
import { useComposerHandleContext } from "~/composerHandleContext";
import { useStableCallback } from "~/hooks/useStableCallback";

import type { DesignComposer, DesignTarget } from "./designComposer";
import type { DesignThread } from "./useDesignThread";

export type DesignSelection = ReturnType<typeof useDesignSelection>;

/** Whether an agent turn may start now. */
export const canAskDesign = ({ agent, canOperate }: DesignThread) =>
  canOperate && (agent.type === "idle" || agent.type === "failed");

/**
 * What the user selected on the page. Their words in the conversation and the page's buttons are
 * both about it, and a button takes along what is written in the composer.
 */
export function useDesignSelection(thread: DesignThread, stage: DesignStage) {
  const gt = useGT();
  const composerRef = useComposerHandleContext();
  const { rounds, picked } = designProgress(thread.design.steps);
  // Both hold only for the rounds they were made in: a new one opens by itself, with no choice.
  const [opened, setOpened] = useState<{ readonly rounds: number; readonly round: number }>();
  const [chosen, setChosen] = useState<{ round: number; letters: ReadonlyArray<string> }>();
  const [picking, setPicking] = useState(false);
  const [parts, setParts] = useState<ReadonlyArray<HtmlPick>>([]);
  /** Closed for the parts selected so far; they stay selected for the user's words. */
  const [controlsClosed, setControlsClosed] = useState(false);
  /** The button being pressed, while its request goes out through the composer. */
  const pressedRef = useRef<DesignRequest | null>(null);

  const round = opened?.rounds === rounds ? opened.round : rounds;
  // The variant already being worked on stays selected, so words written here are still about it.
  const inOrderChosen =
    chosen?.round === round ? chosen.letters : picked?.round === round ? [picked.letter] : [];
  const letters = DESIGN_LETTERS.filter((letter) => inOrderChosen.includes(letter));
  const [first, second] = letters;
  const clearParts = () => {
    setParts([]);
    setPicking(false);
  };
  const togglePart = (part: HtmlPick) =>
    setParts((current) => {
      const others = current.filter(({ selector }) => selector !== part.selector);
      return others.length < current.length ? others : [...current, part];
    });

  const canAsk = canAskDesign(thread);
  const clearLetters = () => setChosen({ round, letters: [] });
  const target: DesignTarget | null = !canAsk
    ? null
    : stage === "directions"
      ? second !== undefined
        ? {
            request: { type: "round", from: "mix", variants: { round, letters } },
            label: gt`Sending mixes ${{ first }} and ${{ second }}`,
            onClear: clearLetters,
          }
        : first !== undefined && thread.canWrite
          ? {
              request: { type: "edit", change: "words" },
              label: gt`Sending changes ${{ letter: first }}`,
              onClear: clearLetters,
            }
          : null
      : stage === "refine" || stage === "handoff"
        ? {
            request: { type: "edit", change: "words", parts },
            label: parts.length === 0 ? null : gt`Only change`,
            parts: parts.map((part) => ({
              key: part.selector,
              name: htmlPickName(part),
              onRemove: () => togglePart(part),
            })),
            onClear: clearParts,
          }
        : null;
  const placeholder = !canAsk
    ? null
    : stage === "brief"
      ? gt`Anything else it should know`
      : target === null
        ? null
        : stage === "directions"
          ? second !== undefined
            ? gt`Say how to mix ${{ first }} and ${{ second }}`
            : gt`Say what to change in ${{ letter: first }}`
          : parts.length > 0
            ? gt`Say what to change in what you selected`
            : gt`Say what to change in ${{ letter: picked?.letter ?? "" }}`;

  const beginTurn = useStableCallback((): ReturnType<DesignComposer["beginTurn"]> => {
    const pressed = pressedRef.current;
    const request = pressed ?? target?.request ?? null;
    if (request === null) return null;
    // Words about a variant are the first change to it, so it becomes the page before they go out.
    const variant =
      pressed === null &&
      stage === "directions" &&
      request.type === "edit" &&
      first !== undefined &&
      (picked?.round !== round || picked.letter !== first)
        ? first
        : null;
    return async (words) => {
      const plain =
        pressed === null &&
        // A command, only attachments, or a step's own message sent once more.
        (words.trim() === "" || words.trimStart().startsWith("/") || readDesignMessage(words));
      if (plain) return { text: words, onSent: () => {} };
      if (variant !== null && !(await thread.pick(round, variant))) return null;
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
    rounds,
    round,
    openRound: (next: number) => setOpened({ rounds, round: next }),
    letters,
    toggleLetter: (letter: string) =>
      setChosen({
        round,
        letters: inOrderChosen.includes(letter)
          ? inOrderChosen.filter((other) => other !== letter)
          : [...inOrderChosen, letter].slice(-2),
      }),
    picking: picking && canAsk,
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
    clearParts,
    /** Asks for a step the way the page's buttons do. */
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
