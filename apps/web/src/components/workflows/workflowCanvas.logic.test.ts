import type { WorkflowMachineNode, WorkflowMachineState } from "@t3tools/contracts/workflowMachine";
import { describe, expect, it } from "vite-plus/test";

import {
  canvasNodeOrigin,
  canvasRunPath,
  initialCanvasViewport,
  layoutWorkflowCanvas,
  READABLE_ZOOM,
  withoutCode,
  type CanvasLayout,
} from "./workflowCanvas.logic";

const state = (name: string, line = 1): WorkflowMachineState => ({
  type: "state",
  kind: "step",
  name,
  match: name,
  line,
});

const fetch = state("fetch", 3);
const fix = state("fix", 5);
const poll = state("poll", 7);
const nightly: WorkflowMachineNode[] = [
  fetch,
  {
    type: "branch",
    line: 4,
    arms: [
      {
        condition: "!changed",
        body: [{ type: "end", line: 4, outcome: "skip", detail: "nothing new" }],
      },
      { condition: null, body: [] },
    ],
  },
  fix,
  { type: "loop", line: 6, condition: "i < 3", body: [poll] },
];

const nodeOf = (layout: CanvasLayout, kind: string, name?: string) =>
  layout.nodes.find(
    (node) =>
      node.data.kind === kind &&
      (name === undefined || (node.data.kind === "state" && node.data.state.name === name)),
  )!;

const joined = (layout: CanvasLayout) =>
  layout.edges.map((edge) => {
    const label = (id: string) => {
      const node = layout.nodes.find((each) => each.id === id)!;
      return node.data.kind === "state" ? node.data.state.name : node.data.kind;
    };
    return `${label(edge.source)}${edge.sourceHandle === null ? "" : `[${edge.sourceHandle}]`}>${label(edge.target)}`;
  });

describe("layoutWorkflowCanvas", () => {
  it("joins a flow from its start to its end, a branch leaving by one handle per way", () => {
    const layout = layoutWorkflowCanvas(nightly);
    expect(joined(layout).toSorted()).toEqual([
      "branch[arm-0]>end",
      "branch[arm-1]>fix",
      "fetch>branch",
      "fix>group",
      "group>end",
      "start>fetch",
    ]);
  });

  it("puts a loop's states in a group around them, after the group itself", () => {
    const layout = layoutWorkflowCanvas(nightly);
    const group = nodeOf(layout, "group");
    const inner = nodeOf(layout, "state", "poll");
    expect(inner.parentId).toBe(group.id);
    expect(layout.nodes.indexOf(group)).toBeLessThan(layout.nodes.indexOf(inner));
    expect(inner.x + inner.width).toBeLessThanOrEqual(group.width);
    expect(inner.y + inner.height).toBeLessThanOrEqual(group.height);
    expect(canvasNodeOrigin(layout, inner.id)).toEqual({
      x: group.x + inner.x,
      y: group.y + inner.y,
    });
  });

  it("runs left to right", () => {
    const layout = layoutWorkflowCanvas(nightly);
    const xs = ["start", "fetch", "fix"].map((name) =>
      name === "start" ? nodeOf(layout, "start").x : nodeOf(layout, "state", name).x,
    );
    expect(xs).toEqual([...xs].toSorted((a, b) => a - b));
    for (const node of layout.nodes.filter((each) => each.parentId === null)) {
      expect(node.x + node.width).toBeLessThanOrEqual(layout.width);
      expect(node.y + node.height).toBeLessThanOrEqual(layout.height);
    }
  });

  it("still draws what follows a way out of the run", () => {
    const layout = layoutWorkflowCanvas([{ type: "end", line: 2, outcome: "stop" }, fix]);
    expect(nodeOf(layout, "state", "fix")).toBeDefined();
    expect(joined(layout).toSorted()).toEqual(["fix>end", "start>end"]);
  });
});

describe("canvasRunPath", () => {
  it("follows the states that ran through the branches and groups between them", () => {
    const layout = layoutWorkflowCanvas(nightly);
    const path = canvasRunPath(layout, (each) => each === fetch || each === fix || each === poll);
    const visited = [...path.nodes].map(
      (id) => layout.nodes.find((node) => node.id === id)!.data.kind,
    );
    expect(visited.toSorted()).toEqual(["branch", "group", "start", "state", "state", "state"]);
    const taken = joined({
      ...layout,
      edges: layout.edges.filter((edge) => path.edges.has(edge.id)),
    });
    expect(taken.toSorted()).toEqual([
      "branch[arm-1]>fix",
      "fetch>branch",
      "fix>group",
      "start>fetch",
    ]);
  });
});

describe("initialCanvasViewport", () => {
  it("fits a machine that is readable whole, centred", () => {
    const view = initialCanvasViewport(
      { width: 400, height: 100 },
      { width: 800, height: 300 },
      null,
    );
    expect(view).toEqual({ x: 200, y: 100, zoom: 1 });
  });

  it("keeps a wide machine readable from its start, or around the state a run is at", () => {
    const layout = { width: 3000, height: 100 };
    const box = { width: 600, height: 300 };
    const fromStart = initialCanvasViewport(layout, box, null);
    expect(fromStart.zoom).toBeGreaterThanOrEqual(READABLE_ZOOM);
    expect(fromStart.x).toBe(20);
    const around = initialCanvasViewport(layout, box, { x: 1500, y: 50 });
    expect(around.x + 1500 * around.zoom).toBeCloseTo(300);
    const atEnd = initialCanvasViewport(layout, box, { x: 2990, y: 50 });
    expect(atEnd.x + 3000 * atEnd.zoom).toBeCloseTo(580);
  });
});

describe("canvasRunPath ends", () => {
  it("counts the one end a finished run could have reached", () => {
    const layout = layoutWorkflowCanvas(nightly);
    const path = canvasRunPath(layout, (each) => each === fetch, "skip");
    const skip = layout.nodes.find(
      (node) => node.data.kind === "end" && node.data.outcome === "skip",
    )!;
    expect(path.nodes.has(skip.id)).toBe(true);
    expect([...path.edges].some((id) => id.endsWith(`>${skip.id}`))).toBe(true);
  });

  it("counts no end when more than one could have been reached", () => {
    const layout = layoutWorkflowCanvas([
      fetch,
      {
        type: "branch",
        line: 4,
        arms: [
          { condition: "a", body: [{ type: "end", line: 4, outcome: "stop", detail: "a" }] },
          { condition: null, body: [{ type: "end", line: 5, outcome: "stop", detail: "b" }] },
        ],
      },
    ]);
    const path = canvasRunPath(layout, (each) => each === fetch, "stop");
    expect(
      layout.nodes.filter((node) => path.nodes.has(node.id)).map((node) => node.data.kind),
    ).toEqual(["start", "state"]);
  });
});

describe("withoutCode", () => {
  it("reads what a template fills in as an ellipsis, however deep its braces go", () => {
    expect(withoutCode("MR !{payload.mr} 没有合入：{merged.reason}")).toBe("MR !… 没有合入：…");
    expect(withoutCode('预检没过：{plan.blockers.join("；") || ({ a: 1 }).a}')).toBe("预检没过：…");
    expect(withoutCode("plain")).toBe("plain");
  });
});
