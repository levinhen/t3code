import type { WorkflowRun } from "@t3tools/contracts/workflow";
import { describe, expect, it } from "vite-plus/test";

import { workflowRunThumbnail } from "./workflowRunThumbnail.ts";

const BOX = { width: 88, height: 56 };
const node = (fields: Partial<WorkflowRun>) => ({
  run: {
    runId: "r1",
    workflow: "release",
    version: 1,
    title: "Release",
    status: "running",
    detail: null,
    result: null,
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    startedAt: "2026-12-16T09:00:00.000Z",
    updatedAt: "2026-12-16T09:00:00.000Z",
    endedAt: null,
    ...fields,
  } satisfies WorkflowRun,
  children: [],
  questions: [],
});

describe("workflowRunThumbnail", () => {
  it("draws a run with no outline as one mark in its state's tone", () => {
    const drawn = workflowRunThumbnail(node({ status: "paused" }), BOX);
    expect(drawn.marks).toEqual([{ x: 44, y: 28, quick: false, tone: "failed" }]);
    expect(drawn.rail).toBeNull();
  });

  it("stacks steps under way together, and says who has the run's turn", () => {
    const drawn = workflowRunThumbnail(node({ outline: ". acar kr" }), BOX);
    expect(drawn.marks.map((mark) => [mark.x, mark.y, mark.tone, mark.quick])).toEqual([
      [10, 28, "done", true],
      [24, 22, "working", false],
      [24, 34, "done", false],
      [38, 28, "input", false],
    ]);
    expect(drawn.stacks).toEqual([{ x: 24, top: 22, bottom: 34 }]);
    expect(drawn.rail).toEqual({ from: 10, to: 38, y: 28 });
    // Under way, so the rail goes on past the last place.
    expect(drawn.goesOnFrom).toBe(38);
  });

  it("centres a finished run, and quiets what its cancelling has not closed yet", () => {
    const drawn = workflowRunThumbnail(
      node({ outline: "ac ar", status: "cancelled", endedAt: "2026-12-16T09:05:00.000Z" }),
      BOX,
    );
    expect(drawn.marks.map((mark) => [mark.x, mark.tone])).toEqual([
      [37, "done"],
      [51, "quiet"],
    ]);
    expect(drawn.goesOnFrom).toBeNull();
  });

  it("keeps the latest places of a run too long to fit, and keeps a column to three", () => {
    const drawn = workflowRunThumbnail(node({ outline: `${"ac ".repeat(10)}acacacsfkr` }), BOX);
    expect(drawn.cutAt).toBe(10);
    expect(new Set(drawn.marks.map((mark) => mark.x)).size).toBe(7);
    const last = Math.max(...drawn.marks.map((mark) => mark.x));
    expect(last).toBeCloseTo(78);
    expect(drawn.marks.filter((mark) => mark.x === last).map((mark) => mark.tone)).toEqual([
      "input",
      "failed",
      "done",
    ]);
  });
});
