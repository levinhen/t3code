import type { DesignStep } from "@t3tools/contracts";
import {
  DESIGN_LETTERS,
  designProgress,
  designVariantName,
  designVariantPath,
} from "@t3tools/shared/designStudio";
import { part, plural, useGT, useMessages } from "gt-react";

import { HtmlTweakValuesContext } from "../files/htmlTweakValuesContext";
import { type CanvasRow, roundStep } from "./designCanvasLayout";
import { CanvasLabel, DesignFrame } from "./DesignFrame";
import { designStepText } from "./designTrail";
import { useDesignFile, type DesignThread } from "./useDesignThread";

/** Rounds before these load a page only once it is selected. */
const LOADED_ROUNDS = 5;

/** Every round of a design: three pages in a row under what was asked for. */
export function DesignRounds(props: {
  readonly thread: DesignThread;
  readonly rows: ReadonlyArray<CanvasRow>;
  readonly selected: ReadonlyArray<string>;
  readonly entered: string | null;
  readonly onSelect: (id: string) => void;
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
        return [
          <div
            key={round.round}
            className="absolute"
            style={{ left: row.x, top: row.y, width: row.width }}
          >
            <CanvasLabel
              raised
              name={thread.screen === null ? name : `${thread.screen.name} · ${name}`}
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
  const { rounds } = designProgress(design.steps);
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
        files[letter].contents === null && !files[letter].loading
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
