import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { parseWorkflowRunOutline, workflowRunOutline } from "./workflowRunOutline.ts";

const START_MS = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"));
const at = (seconds: number) => DateTime.formatIso(DateTime.makeUnsafe(START_MS + seconds * 1000));
const step = (
  kind: "step" | "wait" | "agent" | "ask" | "sleep" | "queue",
  from: number,
  to: number | null,
  fields: { readonly status?: "running" | "completed" | "failed"; readonly attempts?: number } = {},
) => ({
  kind,
  status: fields.status ?? (to === null ? "running" : "completed"),
  attempts: fields.attempts ?? 1,
  startedAt: at(from),
  endedAt: to === null ? null : at(to),
});

it("folds quick steps between the ones that took time, as the timeline does", () => {
  assert.equal(
    workflowRunOutline([
      step("step", 0, 0),
      step("step", 0, 0),
      step("agent", 1, 30),
      step("step", 30, 30),
      step("ask", 31, null),
    ]),
    ". ac . kr",
  );
});

it("keeps a quick step that failed or was tried again as a step of its own", () => {
  assert.equal(
    workflowRunOutline([
      step("step", 0, 0, { status: "failed" }),
      step("step", 1, 1, { attempts: 2 }),
    ]),
    "sf sc",
  );
});

it("puts steps under way at once in one place, and the next one after them in its own", () => {
  // A step still under way is beside everything that starts after it.
  assert.equal(
    workflowRunOutline([
      step("agent", 0, 20),
      step("agent", 1, 40),
      step("agent", 2, null),
      step("step", 41, 60),
    ]),
    "acacarsc",
  );
  assert.equal(
    workflowRunOutline([step("agent", 0, 20), step("agent", 1, 40), step("step", 41, 60)]),
    "acac sc",
  );
});

it("keeps the latest places of a long run", () => {
  const steps = Array.from({ length: 50 }, (_, index) => step("agent", index * 10, index * 10 + 5));
  const outline = workflowRunOutline([...steps, step("ask", 600, null)]);
  assert.equal(outline.split(" ").length, 40);
  assert.isTrue(outline.endsWith(" kr"));
});

it("reads an outline back, and a letter it does not know as a finished step", () => {
  assert.deepStrictEqual(parseWorkflowRunOutline(". acar zr xy"), [
    [{ kind: "quick" }],
    [
      { kind: "agent", status: "completed" },
      { kind: "agent", status: "running" },
    ],
    [{ kind: "sleep", status: "running" }],
    [{ kind: "step", status: "completed" }],
  ]);
  assert.deepStrictEqual(parseWorkflowRunOutline(""), []);
});
