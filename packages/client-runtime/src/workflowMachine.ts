import type {
  WorkflowMachineEndOutcome,
  WorkflowMachineNode,
  WorkflowMachineState,
  WorkflowStep,
} from "@t3tools/contracts";

import type { WorkflowRunTone } from "./workflows.ts";

// A workflow's machine drawn left to right: the flow runs along a line, a branch splits at a
// diamond with the way that goes on kept on the line and the others below it, and a loop's way
// back runs over its top. Sizes are guessed from the text, so web and mobile lay out the same.

export const MACHINE_STATE_HEIGHT = 26;
export const MACHINE_MARK_SIZE = 16;
export const MACHINE_FONT = 11;
export const MACHINE_LABEL_FONT = 10;
export const MACHINE_STATE_MAX_WIDTH = 200;
/** What a state's box holds besides its name: padding and its kind's icon. */
const STATE_CHROME = 8 + 12 + 5 + 8;
const STATE_MIN_WIDTH = 64;
const GAP = 22;
const ROW_GAP = 12;
const DIAMOND = 10;
const LEAD_MIN = 22;
const LEAD_MAX = 150;
const JOIN = 12;
const LOOP_SIDE = 14;
const LOOP_TOP = 20;
const BAR = 6;
const PAD = 8;

export type MachineMarkKind = "start" | WorkflowMachineEndOutcome;

export interface MachineStateBox {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly state: WorkflowMachineState;
}

export interface MachineMark {
  readonly id: string;
  /** The mark's centre. */
  readonly x: number;
  readonly y: number;
  readonly kind: MachineMarkKind;
  readonly line: number | null;
  readonly detail: string | null;
}

export interface MachineLine {
  readonly points: ReadonlyArray<readonly [number, number]>;
  readonly arrow: boolean;
}

export interface MachineLabel {
  /** Left end of the text's baseline. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  /** A branch's condition or a loop's, as written; `otherwise` and `each` are words to show. */
  readonly text: string | { readonly word: "otherwise" | "each" };
  readonly kind: "branch" | "loop" | "each";
}

export interface MachineLayout {
  readonly width: number;
  readonly height: number;
  readonly states: ReadonlyArray<MachineStateBox>;
  readonly marks: ReadonlyArray<MachineMark>;
  readonly lines: ReadonlyArray<MachineLine>;
  readonly labels: ReadonlyArray<MachineLabel>;
  /** Where a branch splits: the diamond's centre. */
  readonly decisions: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  /** Where arms that run at once split and join. */
  readonly bars: ReadonlyArray<{
    readonly x: number;
    readonly top: number;
    readonly bottom: number;
  }>;
}

interface Out {
  states: MachineStateBox[];
  marks: MachineMark[];
  lines: MachineLine[];
  labels: MachineLabel[];
  decisions: Array<{ x: number; y: number }>;
  bars: Array<{ x: number; top: number; bottom: number }>;
}

interface Piece {
  readonly width: number;
  readonly height: number;
  /** Where the flow runs through it, from its top. */
  readonly mid: number;
  /** A way goes on from its right edge. */
  readonly continues: boolean;
  readonly draw: (x: number, y: number, out: Out) => void;
}

/** A text's width in pixels, guessed: wide scripts take a whole em, the rest a little over half. */
export function machineTextWidth(text: string, fontSize: number): number {
  let ems = 0;
  for (const char of text) ems += (char.codePointAt(0) ?? 0) >= 0x2e80 ? 1 : 0.6;
  return Math.ceil(ems * fontSize);
}

const EMPTY: Piece = { width: 0, height: 0, mid: 0, continues: true, draw: () => {} };

/** The words a layout measures for labels that are not code. */
export interface MachineWords {
  readonly otherwise: string;
  readonly each: string;
}

export function layoutWorkflowMachine(
  body: ReadonlyArray<WorkflowMachineNode>,
  words: MachineWords,
): MachineLayout {
  const labelWidth = (text: MachineLabel["text"]) =>
    machineTextWidth(typeof text === "string" ? text : words[text.word], MACHINE_LABEL_FONT);

  const mark = (
    id: string,
    kind: MachineMarkKind,
    line: number | null,
    detail?: string,
  ): Piece => ({
    width: MACHINE_MARK_SIZE,
    height: MACHINE_MARK_SIZE,
    mid: MACHINE_MARK_SIZE / 2,
    continues: kind === "start",
    draw: (x, y, out) => {
      out.marks.push({
        id,
        x: x + MACHINE_MARK_SIZE / 2,
        y: y + MACHINE_MARK_SIZE / 2,
        kind,
        line,
        detail: detail ?? null,
      });
    },
  });

  const state = (id: string, node: WorkflowMachineState): Piece => {
    const width = Math.min(
      MACHINE_STATE_MAX_WIDTH,
      Math.max(STATE_MIN_WIDTH, STATE_CHROME + machineTextWidth(node.name, MACHINE_FONT)),
    );
    return {
      width,
      height: MACHINE_STATE_HEIGHT,
      mid: MACHINE_STATE_HEIGHT / 2,
      continues: true,
      draw: (x, y, out) => {
        out.states.push({ id, x, y, width, height: MACHINE_STATE_HEIGHT, state: node });
      },
    };
  };

  const sequence = (pieces: ReadonlyArray<Piece>): Piece => {
    if (pieces.length === 0) return EMPTY;
    const mid = Math.max(...pieces.map((piece) => piece.mid));
    const height = Math.max(...pieces.map((piece) => mid - piece.mid + piece.height));
    const width =
      pieces.reduce((total, piece) => total + piece.width, 0) + GAP * (pieces.length - 1);
    return {
      width,
      height,
      mid,
      continues: pieces.at(-1)!.continues,
      draw: (x, y, out) => {
        let at = x;
        pieces.forEach((piece, index) => {
          if (index > 0) {
            out.lines.push({
              points: [
                [at - GAP, y + mid],
                [at, y + mid],
              ],
              arrow: true,
            });
          }
          piece.draw(at, y + mid - piece.mid, out);
          at += piece.width + GAP;
        });
      },
    };
  };

  /**
   * Rows that split from one point and, where they go on, join again: a branch's arms or arms
   * that run at once. The first row stays on the flow's line.
   */
  const rows = (
    arms: ReadonlyArray<{ readonly piece: Piece; readonly label: MachineLabel["text"] | null }>,
    split: "diamond" | "bar",
  ): Piece => {
    const head = split === "diamond" ? DIAMOND : BAR;
    const leads = arms.map((arm) =>
      arm.label === null
        ? LEAD_MIN
        : Math.min(LEAD_MAX, Math.max(LEAD_MIN, labelWidth(arm.label) + 10)),
    );
    const ends = arms.map((arm, index) => head + leads[index]! + arm.piece.width);
    const going = arms.some((arm) => arm.piece.continues);
    const joinX = Math.max(...ends) + JOIN;
    const width = going ? joinX + (split === "bar" ? BAR : 0) : Math.max(...ends);
    // Each row's flow line, from the top; a labelled row keeps room for its label above it.
    const labelRoom = MACHINE_LABEL_FONT + 4;
    const lines: number[] = [];
    let bottom = 0;
    arms.forEach((arm, index) => {
      const above = Math.max(arm.piece.mid, arm.label === null ? 0 : labelRoom);
      const top = index === 0 ? 0 : bottom + ROW_GAP;
      const line = top + above;
      lines.push(line);
      bottom = Math.max(line - arm.piece.mid + arm.piece.height, line + 2);
    });
    const mid = lines[0]!;
    return {
      width,
      height: bottom,
      mid,
      continues: going,
      draw: (x, y, out) => {
        const splitX = x + head / 2;
        const midY = y + mid;
        if (split === "diamond") out.decisions.push({ x: splitX, y: midY });
        else out.bars.push({ x: splitX, top: midY - 8, bottom: y + lines.at(-1)! + 8 });
        arms.forEach((arm, index) => {
          const rowY = y + lines[index]!;
          const start = x + head + leads[index]!;
          const end = start + arm.piece.width;
          const turn = index === 0 ? x + head : splitX;
          const from: Array<readonly [number, number]> =
            index === 0
              ? [[x + head, rowY]]
              : [
                  [splitX, midY + (split === "diamond" ? DIAMOND / 2 : 0)],
                  [splitX, rowY],
                ];
          if (arm.label !== null) {
            out.labels.push({
              x: turn + 5,
              y: rowY - 4,
              width: start - turn - 8,
              text: arm.label,
              kind: typeof arm.label === "string" ? "branch" : "each",
            });
          }
          if (arm.piece.width === 0) {
            if (arm.piece.continues) {
              out.lines.push({
                points:
                  index === 0
                    ? [...from, [x + joinX, rowY]]
                    : [...from, [x + joinX, rowY], [x + joinX, midY]],
                arrow: false,
              });
            }
            return;
          }
          out.lines.push({ points: [...from, [start, rowY]], arrow: true });
          arm.piece.draw(start, rowY - arm.piece.mid, out);
          if (arm.piece.continues) {
            out.lines.push({
              points:
                index === 0
                  ? [
                      [end, rowY],
                      [x + joinX, rowY],
                    ]
                  : [
                      [end, rowY],
                      [x + joinX, rowY],
                      [x + joinX, midY],
                    ],
              arrow: false,
            });
          }
        });
        if (split === "bar" && going) {
          out.bars.push({ x: x + joinX + BAR / 2, top: midY - 8, bottom: y + lines.at(-1)! + 8 });
          out.lines.push({
            points: [
              [x + joinX, midY],
              [x + joinX + BAR, midY],
            ],
            arrow: false,
          });
        }
      },
    };
  };

  const node = (current: WorkflowMachineNode, id: string): Piece => {
    switch (current.type) {
      case "state":
        return state(id, current);
      case "end":
        return mark(id, current.outcome, current.line, current.detail);
      case "branch": {
        const arms = current.arms.map((arm, index) => ({
          piece: block(arm.body, `${id}.${index}`),
          label: arm.label ?? { word: "otherwise" as const },
        }));
        // The first way that goes on keeps the line; the ones that end hang below it.
        const main = Math.max(
          0,
          arms.findIndex((arm) => arm.piece.continues),
        );
        const ordered = [arms[main]!, ...arms.filter((_, index) => index !== main)];
        // The way taken when nothing else is goes unlabelled when it is the line itself.
        const first = ordered[0]!;
        const unnamed = current.arms[main]?.label === null && first.piece.width === 0;
        return rows([unnamed ? { ...first, label: null } : first, ...ordered.slice(1)], "diamond");
      }
      case "parallel": {
        const arms = current.arms.map((arm, index) => block(arm, `${id}.${index}`));
        if (current.each) {
          return rows([{ piece: arms[0] ?? EMPTY, label: { word: "each" } }], "bar");
        }
        return rows(
          arms.map((piece) => ({ piece, label: null })),
          "bar",
        );
      }
      case "loop": {
        const inner = block(current.body, `${id}.0`);
        const mid = LOOP_TOP + inner.mid;
        return {
          width: LOOP_SIDE + inner.width + LOOP_SIDE,
          height: LOOP_TOP + inner.height,
          mid,
          continues: true,
          draw: (x, y, out) => {
            const midY = y + mid;
            const headX = x + LOOP_SIDE / 2;
            const endX = x + LOOP_SIDE + inner.width;
            const backX = endX + LOOP_SIDE / 2;
            const topY = y + LOOP_TOP - 8;
            out.lines.push({
              points: [
                [x, midY],
                [x + LOOP_SIDE, midY],
              ],
              arrow: inner.width > 0,
            });
            inner.draw(x + LOOP_SIDE, y + LOOP_TOP, out);
            if (inner.continues) {
              out.lines.push({
                points: [
                  [endX, midY],
                  [backX, midY],
                  [backX, topY],
                  [headX, topY],
                  [headX, midY - 1],
                ],
                arrow: true,
              });
            }
            out.lines.push({
              points: [
                [inner.continues ? backX : endX, midY],
                [x + LOOP_SIDE * 2 + inner.width, midY],
              ],
              arrow: false,
            });
            out.labels.push({
              x: headX + 6,
              y: topY - 3,
              width: Math.max(0, backX - headX - 12),
              text: current.label,
              kind: "loop",
            });
          },
        };
      }
    }
  };

  const block = (nodes: ReadonlyArray<WorkflowMachineNode>, id: string): Piece =>
    sequence(nodes.map((current, index) => node(current, `${id}.${index}`)));

  const whole = block(body, "m");
  const pieces = [mark("start", "start", null), ...(whole.width === 0 ? [] : [whole])];
  if (whole.continues) pieces.push(mark("end", "done", null));
  const all = sequence(pieces);
  const out: Out = { states: [], marks: [], lines: [], labels: [], decisions: [], bars: [] };
  all.draw(PAD, PAD, out);
  return { width: all.width + PAD * 2, height: all.height + PAD * 2, ...out };
}

export interface MachineStateProgress {
  readonly tone: WorkflowRunTone;
  /** The run's steps this state ran as, in the order they started. */
  readonly steps: ReadonlyArray<WorkflowStep>;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const patternOf = (match: string) =>
  new RegExp(`^${match.split("*").map(escapeRegExp).join(".+")}$`, "s");

function statesOf(body: ReadonlyArray<WorkflowMachineNode>): WorkflowMachineState[] {
  return body.flatMap((node) => {
    switch (node.type) {
      case "state":
        return [node];
      case "branch":
        return node.arms.flatMap((arm) => statesOf(arm.body));
      case "loop":
        return statesOf(node.body);
      case "parallel":
        return node.arms.flatMap(statesOf);
      case "end":
        return [];
    }
  });
}

/**
 * Which states a run went through, from its steps' names. A step counts for the states whose
 * name says the most of it, so `mr-wait-3` is a `mr-wait-{i}` and not a `mr-{i}`.
 */
export function workflowMachineProgress(
  body: ReadonlyArray<WorkflowMachineNode>,
  steps: ReadonlyArray<WorkflowStep>,
  ended: boolean,
): ReadonlyMap<WorkflowMachineState, MachineStateProgress> {
  const states = statesOf(body).flatMap((state) =>
    state.match === null
      ? []
      : [
          {
            state,
            pattern: patternOf(state.match),
            weight: state.match.replaceAll("*", "").length,
          },
        ],
  );
  const ran = new Map<WorkflowMachineState, WorkflowStep[]>();
  for (const step of steps) {
    // A place in a pool is the engine's step, not one the file wrote.
    if (step.kind === "queue") continue;
    const matching = states.filter((entry) => entry.pattern.test(step.name));
    const best = Math.max(...matching.map((entry) => entry.weight));
    for (const entry of matching) {
      if (entry.weight !== best) continue;
      ran.set(entry.state, [...(ran.get(entry.state) ?? []), step]);
    }
  }
  return new Map(
    [...ran].map(([state, list]): [WorkflowMachineState, MachineStateProgress] => [
      state,
      { tone: toneOf(list.at(-1)!, ended), steps: list },
    ]),
  );
}

function toneOf(step: WorkflowStep, ended: boolean): WorkflowRunTone {
  if (step.status === "completed") return "done";
  if (step.status === "failed") return "failed";
  // Cancelling a run closes its steps a moment after the run itself ends.
  if (ended) return "quiet";
  if (step.kind === "ask") return "input";
  return step.kind === "sleep" || step.kind === "wait" || step.kind === "queue"
    ? "quiet"
    : "working";
}
