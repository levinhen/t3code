import type { WorkflowStep } from "@t3tools/contracts/workflow";
import type { WorkflowMachineNode } from "@t3tools/contracts/workflowMachine";
import { describe, expect, it } from "vite-plus/test";

import { workflowMachineProgress } from "./workflowMachine.ts";

const state = (name: string, kind: "step" | "agent" | "ask" | "sleep" = "step") =>
  ({
    type: "state",
    kind,
    name: name.replace("*", "{i}"),
    match: name,
    line: 1,
  }) as const;
const step = (
  name: string,
  status: WorkflowStep["status"],
  kind: WorkflowStep["kind"] = "step",
): WorkflowStep => ({
  name,
  kind,
  status,
  attempts: 1,
  detail: null,
  threadId: null,
  environmentId: null,
  result: null,
  said: null,
  startedAt: "2026-12-18T00:00:00.000Z",
  endedAt: status === "running" ? null : "2026-12-18T00:01:00.000Z",
});

describe("workflowMachineProgress", () => {
  const poll = state("mr-*");
  const wait = state("mr-wait-*", "sleep");
  const ship = state("ship", "ask");
  const body: WorkflowMachineNode[] = [
    { type: "loop", line: 1, condition: "i <= 3", body: [poll, wait] },
    ship,
    state("release", "agent"),
  ];

  it("counts each step for the state whose name says the most of it", () => {
    const progress = workflowMachineProgress(
      body,
      [
        step("mr-1", "completed"),
        step("mr-wait-1", "completed", "sleep"),
        step("mr-2", "completed"),
        step("@pool:mr", "completed", "queue"),
        step("ship", "running", "ask"),
      ],
      false,
    );
    expect(progress.get(poll)?.steps.map((each) => each.name)).toEqual(["mr-1", "mr-2"]);
    expect(progress.get(wait)?.steps.map((each) => each.name)).toEqual(["mr-wait-1"]);
    expect(progress.get(poll)?.tone).toBe("done");
    expect(progress.get(ship)?.tone).toBe("input");
    expect(progress.size).toBe(3);
  });

  it("reads a step still open in an ended run as quiet", () => {
    const progress = workflowMachineProgress(body, [step("ship", "running", "ask")], true);
    expect(progress.get(ship)?.tone).toBe("quiet");
  });
});
