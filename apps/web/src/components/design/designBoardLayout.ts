import type { Design, DesignScreen } from "@t3tools/contracts/designs";
import { designPagePath, designProgress } from "@t3tools/shared/designStudio";

import {
  boundsOf,
  type CanvasFrame,
  type CanvasRow,
  COLUMN_GAP,
  OLD_GAP,
  OLD_LINE_GAP,
  type OldDrafts,
  oldRows,
  PAGE,
  PAGE_ID,
  PHONE,
  PHONE_ID,
  type Rect,
  ROW_GAP,
  roundFrames,
  roundStep,
} from "./designCanvasLayout";

/** Between the rows of screens: their names, and the toolbar under a selected one. */
const SCREEN_ROW_GAP = 320;

/** Where one screen of a board sits. */
export interface ScreenPlace {
  readonly screen: DesignScreen;
  /** Null until its sub was started. */
  readonly design: Design | null;
  /** The page, and beside it its phone layout. */
  readonly page: CanvasFrame;
  readonly phone: CanvasFrame | null;
  /** Its rounds of three, below all screens. */
  readonly rounds: ReadonlyArray<CanvasRow>;
  /** What the user set aside of them, below every round. */
  readonly old: ReadonlyArray<CanvasRow>;
}

export interface BoardLayout {
  readonly places: ReadonlyArray<ScreenPlace>;
  /** Every page of the set. */
  readonly pages: Rect;
  /** Of all screens; null while nothing is set aside. */
  readonly old: OldDrafts | null;
}

/** Wide rather than tall, like the canvas. */
const columnsFor = (screens: number) =>
  screens <= 3 ? Math.max(1, screens) : screens === 4 ? 2 : screens <= 9 ? 3 : 4;

/**
 * All screens in a grid that keeps its order, so each is found where it was, and below it the
 * rounds a screen's page was chosen from.
 */
export function designBoardLayout(
  screens: ReadonlyArray<DesignScreen>,
  designs: ReadonlyArray<Design | null>,
): BoardLayout {
  const columns = columnsFor(screens.length);
  const phones = designs.map((design) => design !== null && designProgress(design.steps).phone);
  // Only a column with a phone layout in it is wider.
  const columnX = Array.from({ length: columns }, () => 0);
  for (let column = 1; column < columns; column += 1) {
    const phone = phones.some((shown, index) => shown && index % columns === column - 1);
    columnX[column] =
      columnX[column - 1]! + PAGE.width + COLUMN_GAP + (phone ? PHONE.width + COLUMN_GAP : 0);
  }
  const rowCount = Math.ceil(screens.length / columns);
  let roundsY = rowCount * PAGE.height + (rowCount - 1) * SCREEN_ROW_GAP + ROW_GAP;
  const placed = screens.map((screen, index): Omit<ScreenPlace, "old"> => {
    const design = designs[index] ?? null;
    const x = columnX[index % columns]!;
    const y = Math.floor(index / columns) * (PAGE.height + SCREEN_ROW_GAP);
    const path = designPagePath(screen);
    const rounds: CanvasRow[] = [];
    const count = design === null ? 0 : designProgress(design.steps).rounds;
    for (let number = 1; number <= count; number += 1) {
      const round = roundStep(design!.steps, number);
      if (round === null) continue;
      const frames = roundFrames(design!, number).map((frame) => ({ ...frame, y: roundsY }));
      if (frames.length === 0) continue;
      rounds.push({ round, frames, ...boundsOf(frames) });
      roundsY += PAGE.height + ROW_GAP;
    }
    return {
      screen,
      design,
      page: { id: PAGE_ID, kind: "page", path, x, y, ...PAGE },
      phone: phones[index]
        ? { id: PHONE_ID, kind: "phone", path, x: x + PAGE.width + COLUMN_GAP, y, ...PHONE }
        : null,
      rounds,
    };
  });
  const lineY = roundsY - ROW_GAP + OLD_GAP;
  let oldY = lineY + OLD_LINE_GAP;
  const places = placed.map((place): ScreenPlace => {
    const old = place.design === null ? [] : oldRows(place.design, oldY);
    oldY += old.length * (PAGE.height + ROW_GAP);
    return { ...place, old };
  });
  const old = places.flatMap((place) => place.old);
  return {
    places,
    pages: boundsOf(places.flatMap(({ page, phone }) => (phone === null ? [page] : [page, phone]))),
    old: old.length === 0 ? null : { y: lineY, rows: old },
  };
}

/** How much has been put on the canvas for a screen; more of it takes the camera there. */
export const screenArrivals = ({ design }: Pick<ScreenPlace, "design">): number =>
  design === null
    ? 0
    : 1 +
      design.steps.filter(
        (step) =>
          step._tag === "Round" ||
          step._tag === "Pick" ||
          (step._tag === "Edit" && step.change === "phone"),
      ).length;

/** What arrived last for a screen: a round, or else its page. */
export function newestOf({ design, page, phone, rounds }: ScreenPlace): Rect {
  const arrival = design?.steps.findLast(
    (step) =>
      step._tag === "Round" ||
      step._tag === "Pick" ||
      (step._tag === "Edit" && step.change === "phone"),
  );
  const round = arrival?._tag === "Round" ? rounds.at(-1) : undefined;
  return round ?? (phone === null ? page : boundsOf([page, phone]));
}
