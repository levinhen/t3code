import type { DesignStep } from "@t3tools/contracts/designs";
import {
  DESIGN_LETTERS,
  designProgress,
  designVariantName,
  designVariantPath,
} from "@t3tools/shared/designStudio";
import { part, plural, T, useGT, useMessages } from "gt-react";

import { HtmlTweakValuesContext } from "../files/htmlTweakValuesContext";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { type CanvasRow, roundStep } from "./designCanvasLayout";
import { CanvasLabel, DesignFrame } from "./DesignFrame";
import { designStepText } from "./designTrail";
import { useDesignFile, type DesignThread } from "./useDesignThread";

/** Rounds before these load a page only once it is selected. */
const LOADED_ROUNDS = 5;

/** Rounds of a design, or its old drafts: up to three pages in a row under what was asked for. */
export function DesignRounds(props: {
  readonly thread: DesignThread;
  readonly rows: ReadonlyArray<CanvasRow>;
  readonly selected: ReadonlyArray<string>;
  readonly entered: string | null;
  readonly onSelect: (id: string) => void;
  readonly onSelectRound: (ids: ReadonlyArray<string>) => void;
  readonly onEnter: (id: string) => void;
}) {
  const { thread } = props;
  const gt = useGT();
  const m = useMessages();
  const { rounds } = designProgress(thread.design.steps);
  // Older rounds rarely change, so they are not read again after every command of a run.
  const settled: DesignThread = {
    ...thread,
    mutationId: thread.agent.type === "working" ? "working" : "settled",
  };
  return (
    <HtmlTweakValuesContext value={null}>
      {props.rows.flatMap((row) => {
        const { round } = row;
        if (round === null) return [];
        const latest = round.round === rounds;
        const name = gt`Round ${{ round: round.round }}`;
        const ids = row.frames.map(({ id }) => id);
        return [
          <div
            key={round.round}
            className="absolute"
            style={{ left: row.x, top: row.y, width: row.width }}
          >
            <CanvasLabel
              raised
              name={
                <SharedTooltipTrigger
                  label={<T>Select the whole round</T>}
                  render={
                    <button
                      type="button"
                      aria-pressed={ids.every((id) => props.selected.includes(id))}
                      className="pointer-events-auto -mx-1 cursor-pointer rounded-sm px-1 py-0.5 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      onClick={() => props.onSelectRound(ids)}
                    >
                      {thread.screen === null ? name : `${thread.screen.name} · ${name}`}
                    </button>
                  }
                />
              }
              text={designStepText(round, m) ?? ""}
            />
          </div>,
          ...row.frames.map((frame) => {
            const selected = props.selected.includes(frame.id);
            return (
              <DesignFrame
                key={frame.id}
                frame={frame}
                name={frame.id}
                thread={latest ? thread : settled}
                selected={selected}
                entered={props.entered === frame.id}
                loads={selected || round.round > rounds - LOADED_ROUNDS}
                followed={latest}
                onSelect={() => props.onSelect(frame.id)}
                onEnter={() => props.onEnter(frame.id)}
              />
            );
          }),
        ];
      })}
    </HtmlTweakValuesContext>
  );
}

/** Follows the newest round's files, and says which of them the agent has not written. */
export function useMissingVariants(thread: DesignThread): ReadonlyArray<string> {
  const { design } = thread;
  const { rounds, aside } = designProgress(design.steps);
  const round = Math.max(1, rounds);
  // One call per letter: a round always has the same three files.
  const files = {
    A: useDesignFile(thread, designVariantPath(design, round, "A"), rounds > 0),
    B: useDesignFile(thread, designVariantPath(design, round, "B"), rounds > 0),
    C: useDesignFile(thread, designVariantPath(design, round, "C"), rounds > 0),
  };
  return rounds === 0 || roundStep(design.steps, round)?.unasked === true
    ? []
    : DESIGN_LETTERS.flatMap((letter) =>
        files[letter].contents === null &&
        !files[letter].loading &&
        !aside.has(designVariantName({ round, letter }))
          ? [designVariantPath(design, rounds, letter)]
          : [],
      );
}

/** Which variant the page came from and what happened to it since; null before there was a pick. */
export function usePageNote(steps: ReadonlyArray<DesignStep>): string | null {
  const gt = useGT();
  const { picked, edits } = designProgress(steps);
  if (picked === null) return null;
  const letter = designVariantName(picked);
  return edits === 0
    ? gt`From ${{ letter }}`
    : gt`From ${{ letter }}, ${plural(
        { count: edits },
        { "=1": "changed once", other: part`changed ${{ count: edits }} times` },
      )}`;
}
