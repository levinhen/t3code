import {
  parseWorkflowRunOutline,
  type WorkflowOutlineMark,
} from "@t3tools/shared/workflowRunOutline";

import { workflowRunState, type WorkflowRunNode, type WorkflowRunTone } from "./workflows.ts";

export interface WorkflowThumbnailMark {
  readonly x: number;
  readonly y: number;
  /** Quick steps folded together, drawn smaller than a step that took time. */
  readonly quick: boolean;
  readonly tone: WorkflowRunTone;
}

/** A run's flow drawn small, in a box of the size asked for: what the list's thumbnail draws. */
export interface WorkflowThumbnail {
  readonly marks: ReadonlyArray<WorkflowThumbnailMark>;
  /** The line through the places, at `y`, from the first to the last. */
  readonly rail: { readonly from: number; readonly to: number; readonly y: number } | null;
  /** Steps under way together stand in a column, joined from top to bottom. */
  readonly stacks: ReadonlyArray<{
    readonly x: number;
    readonly top: number;
    readonly bottom: number;
  }>;
  /** Where earlier places that did not fit would be: the rail comes in from the edge. */
  readonly cutAt: number | null;
  /** The run has not ended: its rail goes on to the edge from here. */
  readonly goesOnFrom: number | null;
}

const PAD = 10;
const MIN_GAP = 10;
const MAX_GAP = 14;
const STACK_GAP = 12;
const MAX_STACK = 3;
// What a column too tall to draw keeps: what needs someone, then what went wrong, then the rest.
const SHOWN_FIRST: ReadonlyArray<WorkflowRunTone> = ["input", "failed", "working", "quiet", "done"];

function markTone(mark: WorkflowOutlineMark, ended: boolean): WorkflowRunTone {
  if (mark.kind === "quick" || mark.status === "completed") return "done";
  if (mark.status === "failed") return "failed";
  // Cancelling a run closes its steps a moment after the run itself ends.
  if (ended) return "quiet";
  if (mark.kind === "ask") return "input";
  return mark.kind === "sleep" || mark.kind === "wait" || mark.kind === "queue"
    ? "quiet"
    : "working";
}

/**
 * The run's outline laid out in `width` by `height`: places left to right, the latest kept when
 * they do not all fit. A run without an outline is one mark in the middle, in its state's tone.
 */
export function workflowRunThumbnail(
  node: WorkflowRunNode,
  box: { readonly width: number; readonly height: number },
): WorkflowThumbnail {
  const y = box.height / 2;
  const ended = node.run.endedAt !== null;
  const places = parseWorkflowRunOutline(node.run.outline ?? "");
  if (places.length === 0) {
    return {
      marks: [{ x: box.width / 2, y, quick: false, tone: workflowRunState(node).tone }],
      rail: null,
      stacks: [],
      cutAt: null,
      goesOnFrom: null,
    };
  }
  const room = box.width - 2 * PAD;
  const fits = Math.floor(room / MIN_GAP) + 1;
  const shown = places.slice(-fits);
  const cut = shown.length < places.length;
  const gap = shown.length > 1 ? Math.min(MAX_GAP, room / (shown.length - 1)) : 0;
  const used = gap * (shown.length - 1);
  // A run that goes on, or one cut short, reads from the left; a whole finished one is centred.
  const left = cut || !ended ? PAD : (box.width - used) / 2;
  const marks: WorkflowThumbnailMark[] = [];
  const stacks: Array<WorkflowThumbnail["stacks"][number]> = [];
  shown.forEach((place, index) => {
    const x = left + index * gap;
    const tones = place
      .map((mark) => ({ quick: mark.kind === "quick", tone: markTone(mark, ended) }))
      .sort((a, b) => SHOWN_FIRST.indexOf(a.tone) - SHOWN_FIRST.indexOf(b.tone))
      .slice(0, MAX_STACK);
    const top = y - ((tones.length - 1) * STACK_GAP) / 2;
    tones.forEach((mark, row) => marks.push({ x, y: top + row * STACK_GAP, ...mark }));
    if (tones.length > 1) stacks.push({ x, top, bottom: top + (tones.length - 1) * STACK_GAP });
  });
  return {
    marks,
    rail: shown.length > 1 ? { from: left, to: left + used, y } : null,
    stacks,
    cutAt: cut ? left : null,
    goesOnFrom: ended ? null : left + used,
  };
}
