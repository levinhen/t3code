// A run's outline rides on every run of the live runs list, so it is a short string: the places
// of the run's flow in order, separated by spaces. A place is the steps under way together
// there, two letters each (kind, then status), or `.` for quick steps folded together.

export type WorkflowOutlineKind = "step" | "wait" | "agent" | "ask" | "sleep" | "queue";
export type WorkflowOutlineStatus = "running" | "completed" | "failed";

export type WorkflowOutlineMark =
  | { readonly kind: WorkflowOutlineKind; readonly status: WorkflowOutlineStatus }
  | { readonly kind: "quick" };

export type WorkflowOutline = ReadonlyArray<ReadonlyArray<WorkflowOutlineMark>>;

const KIND_LETTER: Record<WorkflowOutlineKind, string> = {
  step: "s",
  wait: "w",
  agent: "a",
  ask: "k",
  sleep: "z",
  queue: "q",
};
const STATUS_LETTER: Record<WorkflowOutlineStatus, string> = {
  running: "r",
  completed: "c",
  failed: "f",
};
const QUICK = ".";
// Kept as the run's timeline keeps them: a step this short is bookkeeping between the others.
const QUICK_STEP_MS = 1_000;
// What a thumbnail can draw, with room to spare; the latest places are the ones kept.
const MAX_PLACES = 40;
const MAX_TOGETHER = 6;

const kindOf = Object.fromEntries(
  Object.entries(KIND_LETTER).map(([kind, letter]) => [letter, kind as WorkflowOutlineKind]),
);
const statusOf = Object.fromEntries(
  Object.entries(STATUS_LETTER).map(([status, letter]) => [
    letter,
    status as WorkflowOutlineStatus,
  ]),
);

/**
 * A run's steps, in the order they started, as its outline. Places group as the run's timeline
 * groups them: steps that overlapped share a place, and quick steps between them fold into one.
 */
export function workflowRunOutline(
  steps: ReadonlyArray<{
    readonly kind: WorkflowOutlineKind;
    readonly status: WorkflowOutlineStatus;
    readonly attempts: number;
    readonly startedAt: string;
    readonly endedAt: string | null;
  }>,
): string {
  const places: string[] = [];
  let together: string[] = [];
  let until = 0;
  const flush = () => {
    if (together.length > 0) places.push(together.slice(0, MAX_TOGETHER).join(""));
    together = [];
  };
  for (const step of steps) {
    const startMs = Date.parse(step.startedAt);
    const endMs = step.endedAt === null ? Number.POSITIVE_INFINITY : Date.parse(step.endedAt);
    const quick =
      (step.kind === "step" || step.kind === "queue") &&
      step.status === "completed" &&
      step.attempts <= 1 &&
      endMs - startMs < QUICK_STEP_MS;
    if (quick) {
      flush();
      if (places.at(-1) !== QUICK) places.push(QUICK);
      continue;
    }
    const mark = `${KIND_LETTER[step.kind]}${STATUS_LETTER[step.status]}`;
    const openEnd = step.status === "running" ? Number.POSITIVE_INFINITY : endMs;
    if (together.length > 0 && startMs < until) {
      together.push(mark);
      until = Math.max(until, openEnd);
      continue;
    }
    flush();
    together = [mark];
    until = openEnd;
  }
  flush();
  return places.slice(-MAX_PLACES).join(" ");
}

/** An outline as places of marks. A letter from a newer server reads as a plain finished step. */
export function parseWorkflowRunOutline(outline: string): WorkflowOutline {
  return outline
    .split(" ")
    .filter((place) => place !== "")
    .map((place) => {
      if (place === QUICK) return [{ kind: "quick" }];
      const marks: WorkflowOutlineMark[] = [];
      for (let at = 0; at + 1 < place.length; at += 2) {
        marks.push({
          kind: kindOf[place[at]!] ?? "step",
          status: statusOf[place[at + 1]!] ?? "completed",
        });
      }
      return marks;
    });
}
