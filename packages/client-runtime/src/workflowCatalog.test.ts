import type { WorkflowRun } from "@t3tools/contracts/workflow";
import { describe, expect, it } from "vite-plus/test";

import {
  groupWorkflowCatalog,
  parseWorkflowTrigger,
  workflowCatalog,
  workflowPayloadFields,
  workflowPayloadFromValues,
  workflowPayloadInitialValues,
} from "./workflowCatalog.ts";

const run = (overrides: Partial<WorkflowRun> & Pick<WorkflowRun, "runId" | "workflow">) =>
  ({
    version: 1,
    title: overrides.runId,
    status: "completed",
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
    ...overrides,
  }) satisfies WorkflowRun;

describe("groupWorkflowCatalog", () => {
  it("groups by project folder in the order folders first appear, each keeping its order", () => {
    const entries = workflowCatalog({
      workflows: [
        { name: "release", version: 1, triggers: [] },
        { name: "app/watch", version: 1, triggers: [] },
        { name: "other/watch", version: 1, triggers: [] },
        { name: "app/ship", version: 1, triggers: [] },
        { name: "nightly", version: 1, triggers: [] },
      ],
      runs: [],
      questions: [],
    });
    expect(
      groupWorkflowCatalog(entries).map((group) => [
        group.scope,
        group.entries.map((entry) => entry.summary.name),
      ]),
    ).toEqual([
      [null, ["release", "nightly"]],
      ["app", ["app/watch", "app/ship"]],
      ["other", ["other/watch"]],
    ]);
  });
});

describe("workflowCatalog", () => {
  it("counts what each workflow's runs are doing and finds its newest run", () => {
    const entries = workflowCatalog({
      workflows: [
        { name: "release", version: 2, triggers: [] },
        { name: "nightly", version: 1, triggers: ["every 1h"] },
      ],
      runs: [
        run({ runId: "r1", workflow: "release", status: "waiting" }),
        run({
          runId: "r2",
          workflow: "release",
          status: "paused",
          startedAt: "2026-12-16T10:00:00.000Z",
        }),
        run({ runId: "r3", workflow: "release", status: "completed", endedAt: "x" }),
      ],
      questions: [
        {
          runId: "r1",
          name: "ship",
          request: {},
          askedAt: "2026-12-16T09:01:00.000Z",
          thread: null,
        },
      ],
    });
    expect(
      entries.map((entry) => ({
        name: entry.summary.name,
        needsYou: entry.needsYou,
        active: entry.active,
        runs: entry.runs,
        last: entry.lastRun?.runId ?? null,
      })),
    ).toEqual([
      { name: "release", needsYou: 2, active: 2, runs: 3, last: "r2" },
      { name: "nightly", needsYou: 0, active: 0, runs: 0, last: null },
    ]);
  });
});

describe("parseWorkflowTrigger", () => {
  it("takes apart each way the server words a trigger", () => {
    expect(parseWorkflowTrigger("every 1h")).toEqual({ kind: "every", interval: "1h" });
    expect(parseWorkflowTrigger("daily at 09:00")).toEqual({
      kind: "daily",
      time: "09:00",
      weekdays: [],
    });
    expect(parseWorkflowTrigger("daily at 09:00 on Mon, Fri")).toEqual({
      kind: "daily",
      time: "09:00",
      weekdays: [1, 5],
    });
    expect(parseWorkflowTrigger("webhook github")).toEqual({ kind: "webhook", name: "github" });
    expect(parseWorkflowTrigger("new issues in /code/app")).toEqual({
      kind: "issues",
      project: "/code/app",
    });
    expect(parseWorkflowTrigger("new pull requests in app")).toEqual({
      kind: "pull-requests",
      project: "app",
    });
    expect(parseWorkflowTrigger("something new")).toEqual({ kind: "other", text: "something new" });
  });
});

describe("workflow payload form", () => {
  // What `jsonSchemaOf` gives for a Struct with an optional key, a literal union and a record.
  const schema = {
    type: "object",
    properties: {
      name: { type: "string", description: "What to release" },
      notes: { anyOf: [{ type: "string" }, { type: "null" }] },
      count: { type: "integer" },
      dryRun: { type: "boolean" },
      channel: {
        anyOf: [
          { type: "string", enum: ["stable"] },
          { type: "string", enum: ["beta"] },
        ],
      },
      labels: { type: "object", additionalProperties: { type: "string" } },
    },
    required: ["name", "count", "dryRun", "channel"],
    additionalProperties: false,
    $defs: {},
  };

  it("makes a field of each property", () => {
    expect(workflowPayloadFields(schema)).toEqual([
      { name: "name", required: true, description: "What to release", kind: "string" },
      { name: "notes", required: false, description: null, kind: "string" },
      { name: "count", required: true, description: null, kind: "integer" },
      { name: "dryRun", required: true, description: null, kind: "boolean" },
      {
        name: "channel",
        required: true,
        description: null,
        kind: "choice",
        options: ["stable", "beta"],
      },
      { name: "labels", required: false, description: null, kind: "json" },
    ]);
  });

  it("leaves a payload that is not an object to raw JSON", () => {
    expect(workflowPayloadFields({ type: "string" })).toBeNull();
    expect(workflowPayloadFields(undefined)).toBeNull();
  });

  it("follows a reference to a definition", () => {
    expect(
      workflowPayloadFields({
        $ref: "#/$defs/Tick",
        $defs: { Tick: { type: "object", properties: { scheduledAt: { type: "string" } } } },
      }),
    ).toEqual([{ name: "scheduledAt", required: false, description: null, kind: "string" }]);
  });

  it("starts a schedule's tick now and a required choice on its first option", () => {
    const fields = workflowPayloadFields({
      type: "object",
      properties: {
        scheduledAt: { type: "string" },
        channel: { enum: ["stable", "beta"] },
        dryRun: { type: "boolean" },
      },
      required: ["scheduledAt", "channel"],
    });
    expect(workflowPayloadInitialValues(fields ?? [], "2026-12-16T01:02:03.000Z")).toEqual({
      scheduledAt: "2026-12-16T01:02:03.000Z",
      channel: "stable",
      dryRun: false,
    });
  });

  it("reads the values into a payload, leaving out blank optional fields", () => {
    const fields = workflowPayloadFields(schema) ?? [];
    expect(
      workflowPayloadFromValues(fields, {
        name: "0.9.4",
        notes: "",
        count: "3",
        dryRun: true,
        channel: "beta",
        labels: '{"area":"web"}',
      }),
    ).toEqual({
      ok: true,
      value: { name: "0.9.4", count: 3, dryRun: true, channel: "beta", labels: { area: "web" } },
    });
  });

  it("names the first field it cannot read", () => {
    const fields = workflowPayloadFields(schema) ?? [];
    const values = { name: "x", count: "2.5", dryRun: false, channel: "beta", labels: "" };
    expect(workflowPayloadFromValues(fields, values)).toEqual({
      ok: false,
      field: "count",
      problem: "number",
    });
    expect(workflowPayloadFromValues(fields, { ...values, count: "" })).toEqual({
      ok: false,
      field: "count",
      problem: "required",
    });
    expect(workflowPayloadFromValues(fields, { ...values, count: "2", labels: "{" })).toEqual({
      ok: false,
      field: "labels",
      problem: "json",
    });
  });
});
