import type { Design, DesignStep, DesignVariantRef } from "@t3tools/contracts";
import {
  DESIGN_LETTERS,
  designPagePath,
  designProgress,
  designRoundSources,
  designVariantName,
  designVariantPath,
} from "@t3tools/shared/designStudio";

// The canvas is laid out in the pages' own pixels. The first round sits at 0, each later row below
// it, and the brief above it, growing upward, so nothing moves when the brief changes size.
export const PAGE = { width: 1280, height: 860 };
export const PHONE = { width: 390, height: 860 };
export const COLUMN_GAP = 110;
export const ROW_GAP = 760;
const columnX = (column: number) => Math.max(0, column) * (PAGE.width + COLUMN_GAP);
const CANVAS_WIDTH = PAGE.width * 3 + COLUMN_GAP * 2;
/** Screen pixels kept free around what is shown, for the names above it and the bars over it. */
const MARGIN = { side: 28, top: 84, bottom: 104 };

/** The brief is made of the app's own controls, drawn larger to be read among pages. */
export const BRIEF_SCALE = 2.5;
/** Where the brief ends. */
export const BRIEF_BOTTOM = -540;
/** While it is alone it is a column of text; later its answers sit side by side. */
export const briefWidth = (alone: boolean, screenWidth: number) =>
  alone ? Math.min(720, Math.max(280, screenWidth - MARGIN.side * 2)) * BRIEF_SCALE : CANVAS_WIDTH;

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** What the user selects on the canvas: a variant by its name, or the final page. */
export const PAGE_ID = "page";
export const PHONE_ID = "phone";

export interface CanvasFrame extends Rect {
  /** A variant's name, `page` or `phone`. */
  readonly id: string;
  readonly kind: "variant" | "page" | "phone";
  readonly path: string;
}

export interface CanvasRow extends Rect {
  /** `null` for the row of the final page. */
  readonly round: Extract<DesignStep, { _tag: "Round" }> | null;
  readonly frames: ReadonlyArray<CanvasFrame>;
}

export interface CanvasLayout {
  readonly rows: ReadonlyArray<CanvasRow>;
  /** From the page a row started from down to the names above that row, in one line or two. */
  readonly lines: ReadonlyArray<{
    readonly x: number;
    readonly from: number;
    readonly to: number;
    readonly names: 1 | 2;
  }>;
}

/** `"2B"` as a variant; null for the final page. */
export function readVariantName(id: string): DesignVariantRef | null {
  const match = /^(\d+)([A-Z])$/.exec(id);
  return match === null ? null : { round: Number(match[1]), letter: match[2]! };
}

/** The three pages of one round, side by side from the left edge. */
export const roundFrames = (
  design: Pick<Design, "folder">,
  round: number,
): ReadonlyArray<Omit<CanvasFrame, "y">> =>
  DESIGN_LETTERS.map((letter, column) => ({
    id: designVariantName({ round, letter }),
    kind: "variant",
    path: designVariantPath(design, round, letter),
    x: columnX(column),
    ...PAGE,
  }));

/** The step that asked for a round; null when it was never recorded. */
export const roundStep = (steps: ReadonlyArray<DesignStep>, number: number) =>
  steps.findLast(
    (step): step is NonNullable<CanvasRow["round"]> =>
      step._tag === "Round" && step.round === number,
  ) ?? null;

export function designCanvasLayout(design: Pick<Design, "folder" | "steps">): CanvasLayout {
  const { rounds, picked, pickedAfter, phone } = designProgress(design.steps);
  const rows: Array<CanvasRow> = [];
  const lines: Array<CanvasLayout["lines"][number]> = [];
  const addRow = (
    round: CanvasRow["round"],
    frames: ReadonlyArray<Omit<CanvasFrame, "y">>,
    sources: ReadonlyArray<string>,
  ) => {
    const above = rows.at(-1);
    const y = above === undefined ? 0 : above.y + above.height + ROW_GAP;
    const first = frames[0]!;
    const last = frames.at(-1)!;
    // A line past other pages would seem to start from them; the row's name says it instead.
    for (const { id, x, width } of above?.frames ?? []) {
      if (sources.includes(id)) {
        lines.push({
          x: x + width / 2,
          from: y - ROW_GAP,
          to: y,
          names: round === null ? 1 : 2,
        });
      }
    }
    rows.push({
      round,
      frames: frames.map((frame) => ({ ...frame, y })),
      x: first.x,
      y,
      width: last.x + last.width - first.x,
      height: PAGE.height,
    });
  };
  const addPage = () => {
    if (picked === null) return;
    const path = designPagePath(design);
    // Right under the variant it came from.
    const x = columnX(DESIGN_LETTERS.findIndex((letter) => letter === picked.letter));
    addRow(
      null,
      [
        { id: PAGE_ID, kind: "page", path, x, ...PAGE },
        ...(phone
          ? [{ id: PHONE_ID, kind: "phone" as const, path, x: x + columnX(1), ...PHONE }]
          : []),
      ],
      [designVariantName(picked)],
    );
  };
  for (let number = 1; number <= rounds; number += 1) {
    const round = roundStep(design.steps, number);
    if (round !== null) {
      addRow(
        round,
        roundFrames(design, number),
        round.from === "page" ? [PAGE_ID] : designRoundSources(round).map(designVariantName),
      );
    }
    if (number === pickedAfter) addPage();
  }
  return { rows, lines };
}

export const briefRect = (width: number, height: number): Rect => ({
  x: 0,
  y: BRIEF_BOTTOM - height,
  width,
  height,
});

export function boundsOf(rects: ReadonlyArray<Rect>): Rect {
  const x = Math.min(...rects.map((rect) => rect.x));
  const y = Math.min(...rects.map((rect) => rect.y));
  return {
    x,
    y,
    width: Math.max(...rects.map((rect) => rect.x + rect.width)) - x,
    height: Math.max(...rects.map((rect) => rect.y + rect.height)) - y,
  };
}

/** The camera that shows `rect` as large as fits, centered in what the bars leave free. */
export function viewOf(
  rect: Rect,
  screen: { readonly width: number; readonly height: number },
  /** What does not fit at `min` starts at the top left. */
  { min = 0, max = 1 }: { readonly min?: number; readonly max?: number } = {},
) {
  const width = Math.max(1, screen.width - MARGIN.side * 2);
  const height = Math.max(1, screen.height - MARGIN.top - MARGIN.bottom);
  const zoom = Math.max(min, Math.min(width / rect.width, height / rect.height, max));
  return {
    x: MARGIN.side + Math.max(0, width - rect.width * zoom) / 2 - rect.x * zoom,
    y: MARGIN.top + Math.max(0, height - rect.height * zoom) / 2 - rect.y * zoom,
    zoom,
  };
}
