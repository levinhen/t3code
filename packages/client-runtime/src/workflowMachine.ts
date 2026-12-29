import type { WorkflowStep } from "@t3tools/contracts/workflow";
import type { WorkflowMachineNode, WorkflowMachineState } from "@t3tools/contracts/workflowMachine";

import type { WorkflowRunTone } from "./workflows.ts";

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
