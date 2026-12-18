import type { WorkflowMachineNode, WorkflowStep } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { layoutWorkflowMachine, workflowMachineProgress } from "./workflowMachine.ts";

const WORDS = { otherwise: "otherwise", each: "each" };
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

describe("layoutWorkflowMachine", () => {
  it("runs a flow left to right from its start to its end", () => {
    const layout = layoutWorkflowMachine([state("plan"), state("build", "agent")], WORDS);
    expect(layout.marks.map((mark) => mark.kind)).toEqual(["start", "done"]);
    const [plan, build] = layout.states;
    expect(plan!.x).toBeLessThan(build!.x);
    expect(plan!.y).toBe(build!.y);
    const [start, end] = layout.marks;
    expect(start!.x).toBeLessThan(plan!.x);
    expect(end!.x).toBeGreaterThan(build!.x + build!.width);
    expect(layout.lines.filter((line) => line.arrow)).toHaveLength(3);
    expect(layout.width).toBeGreaterThan(end!.x);
  });

  it("keeps the way that goes on on the line and hangs a way out below it", () => {
    const body: WorkflowMachineNode[] = [
      state("ship", "ask"),
      {
        type: "branch",
        line: 2,
        arms: [
          {
            label: 'go.value.choice === "Hold"',
            body: [{ type: "end", line: 2, outcome: "stop" }],
          },
          { label: null, body: [] },
        ],
      },
      state("release", "agent"),
    ];
    const layout = layoutWorkflowMachine(body, WORDS);
    const [ship, release] = layout.states;
    expect(ship!.y).toBe(release!.y);
    const stop = layout.marks.find((mark) => mark.kind === "stop")!;
    expect(stop.y).toBeGreaterThan(ship!.y + ship!.height);
    expect(stop.x).toBeLessThan(release!.x);
    expect(layout.labels).toEqual([
      expect.objectContaining({ text: 'go.value.choice === "Hold"', kind: "branch" }),
    ]);
    expect(layout.decisions).toHaveLength(1);
  });

  it("draws a loop's way back over its top, under its condition", () => {
    const layout = layoutWorkflowMachine(
      [
        {
          type: "loop",
          line: 1,
          label: "i <= 72",
          body: [state("poll-*"), state("wait-*", "sleep")],
        },
      ],
      WORDS,
    );
    const [poll] = layout.states;
    const back = layout.lines.find((line) => line.points.length === 5)!;
    expect(Math.min(...back.points.map(([, y]) => y))).toBeLessThan(poll!.y);
    expect(layout.labels).toEqual([expect.objectContaining({ text: "i <= 72", kind: "loop" })]);
  });

  it("splits arms that run at once between two bars", () => {
    const layout = layoutWorkflowMachine(
      [{ type: "parallel", line: 1, each: false, arms: [[state("a")], [state("b")]] }],
      WORDS,
    );
    const [a, b] = layout.states;
    expect(a!.x).toBe(b!.x);
    expect(b!.y).toBeGreaterThan(a!.y);
    expect(layout.bars).toHaveLength(2);
  });
});

describe("workflowMachineProgress", () => {
  const poll = state("mr-*");
  const wait = state("mr-wait-*", "sleep");
  const ship = state("ship", "ask");
  const body: WorkflowMachineNode[] = [
    { type: "loop", line: 1, label: "i <= 3", body: [poll, wait] },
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
