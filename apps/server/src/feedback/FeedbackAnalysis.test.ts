import { expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Project } from "@t3tools/contracts/project";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Projects from "../project/ProjectService.ts";
import * as Settings from "../serverSettings.ts";
import {
  analysisDue,
  analysisPrompt,
  checkFeedbackAnalysis,
  fitReports,
  type PendingReport,
} from "./FeedbackAnalysis.ts";
import { summarizeToolFailures } from "./toolFailureSummary.ts";

const projectId = ProjectId.make("project:t3code");
const model = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };
const DAY = 24 * 60 * 60 * 1000;

const report = (id: string, trace: string | null = null): PendingReport => ({
  id,
  threadId: "thread:source",
  createdAt: "2026-12-01T00:00:00.000Z",
  kind: "bug",
  subject: "t3_thread_read",
  expected: "Items.",
  actual: "None.",
  workaround: "",
  userRequested: false,
  source: "mcp",
  trace,
});

it("starts an analysis at once the first time, then no sooner than an interval after the last", () => {
  const last = "2026-12-01T00:00:00.000Z";
  const start = Date.parse(last);
  expect(analysisDue(null, "weekly", start)).toBe(true);
  expect(analysisDue(last, "weekly", start + 6 * DAY)).toBe(false);
  expect(analysisDue(last, "weekly", start + 7 * DAY)).toBe(true);
  expect(analysisDue(last, "daily", start + DAY - 1)).toBe(false);
  expect(analysisDue(last, "daily", start + DAY)).toBe(true);
});

it("drops traces before reports, and the newest reports before older ones", () => {
  const trace = JSON.stringify({ turns: 1, textTurns: 1, truncated: false, entries: [] });
  const reports = [report("r1", trace), report("r2"), report("r3")];
  const whole = fitReports(reports, 10_000);
  expect(whole.reports).toEqual(reports);
  expect(whole.tracesLeftOut).toBe(false);
  expect(JSON.parse(whole.lines[0]!).trace).toEqual(JSON.parse(trace));

  const lineLength = JSON.stringify({ ...report("r1"), trace: null }).length;
  const noTraces = fitReports(reports, lineLength * 3 + 2);
  expect(noTraces.reports).toEqual(reports);
  expect(noTraces.tracesLeftOut).toBe(true);
  expect(noTraces.lines.map((line) => JSON.parse(line).trace)).toEqual([null, null, null]);

  const twoFit = fitReports(reports, lineLength * 2 + 1);
  expect(twoFit.reports.map((fitted) => fitted.id)).toEqual(["r1", "r2"]);
  // Even one report that is too long goes alone rather than never.
  expect(fitReports(reports, 10).reports.map((fitted) => fitted.id)).toEqual(["r1"]);

  const prompt = analysisPrompt(noTraces.lines, noTraces.tracesLeftOut);
  expect(prompt).toContain("these 3 agent feedback reports");
  expect(prompt).toContain("`t3 feedback list --json`");
  expect(prompt).toContain("do not edit files");
  expect(analysisPrompt(whole.lines.slice(0, 1), false)).toContain("this agent feedback report");
});

it("groups failures by tool and scrubbed first line across providers, counting each thread once", () => {
  const failure = {
    toolName: "t3-code.t3_shared_query",
    provider: "agy",
    threadId: "thread:a",
    output: "Unknown argument 'a' at 12\nprivate details",
  };
  const summary = summarizeToolFailures("2026-12-01", [
    {
      ...failure,
      provider: "claude",
      toolName: "mcp__t3-code__t3_shared_query",
      output: JSON.stringify({ content: "Error: denied for /home/user/private" }),
    },
    {
      ...failure,
      provider: "codex",
      output: JSON.stringify([{ type: "text", text: "Timeout after 2s\r\nprivate" }]),
    },
    { ...failure, provider: "codex", output: JSON.stringify({ error: "Timeout after 3s" }) },
    failure,
    { ...failure, output: 'Unknown argument "b" at 2' },
    { ...failure, threadId: "thread:b", output: "Unknown argument `c` at 9" },
    { ...failure, toolName: "t3-code.t3_shared_action" },
    { ...failure, provider: "codex" },
    { ...failure, output: "Missing 4cb05cfd-1ed7-4d98-a6b3-342cc10b2534" },
    { ...failure, output: "Missing aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" },
    { ...failure, output: "Can't find 'private value' in thread:source" },
    {
      ...failure,
      output: JSON.stringify({
        content: [
          {
            type: "text",
            text: JSON.stringify({ code: "locked", message: "Index locked at /home/user/private" }),
          },
        ],
      }),
    },
  ]);
  const rows = summary.split("\n").filter((line) => line.startsWith("["));
  expect(rows[0]).toBe('[4,2,"t3_shared_query","agy (3), codex (1)","Unknown argument … at #"]');
  expect(rows).toContain('[2,1,"t3_shared_query","codex","Timeout after #s"]');
  expect(rows).toContain('[1,1,"t3_shared_query","claude","Error: denied for [redacted]"]');
  expect(rows).toContain('[2,1,"t3_shared_query","agy","Missing [redacted]"]');
  expect(rows).toContain('[1,1,"t3_shared_query","agy","locked: Index locked at [redacted]"]');
  expect(rows).toHaveLength(7);
  expect(summary).not.toContain("private");
  expect(summary).not.toContain("thread:");
});

it("limits the failure section to the busiest 20 groups and fits whole rows within 3,000 characters", () => {
  const failures = Array.from({ length: 25 }, (_, i) => ({
    threadId: "source",
    provider: "agy",
    toolName: `t3-code.tool_${i}`,
    output: null,
  }));
  failures.push(failures[24]!);
  const summary = summarizeToolFailures("2026-12-01", failures);
  const rows = summary.split("\n").filter((line) => line.startsWith("["));
  expect(rows).toHaveLength(20);
  expect(rows[0]).toContain("tool_24");
  const long = summarizeToolFailures(
    "2026-12-01",
    failures.map((row) => ({ ...row, output: "x".repeat(300) })),
  );
  expect(long.length).toBeLessThanOrEqual(3_000);
  expect(long).toContain("tool_24");
  for (const line of long.split("\n").filter((line) => line.startsWith("["))) {
    expect(JSON.parse(line)).toHaveLength(5);
  }
});

const harness = Effect.gen(function* () {
  const settings = yield* Ref.make<ServerSettings>({
    ...DEFAULT_SERVER_SETTINGS,
    defaultModelSelection: model,
    agentFeedback: {
      mode: "auto",
      analysisProjectId: projectId,
      analysisInterval: "weekly",
    },
  });
  const project = yield* Ref.make(
    Option.some({ id: projectId, title: "t3code", workspaceRoot: "/home/user/t3code" } as Project),
  );
  const launches = yield* Ref.make<ReadonlyArray<ThreadLaunch.ThreadLaunchInput>>([]);
  const layer = Layer.mergeAll(
    Layer.mock(Settings.ServerSettingsService)({ getSettings: Ref.get(settings) }),
    Layer.mock(Projects.ProjectService)({ getById: () => Ref.get(project) }),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({
      launch: (input) =>
        Ref.updateAndGet(launches, (all) => [...all, input]).pipe(
          Effect.map(
            (all) =>
              ({
                threadId: ThreadId.make(`thread:analysis:${all.length}`),
                resumed: false,
              }) as unknown as ThreadLaunch.ThreadLaunchResult,
          ),
        ),
    }),
  ).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
  return { settings, project, launches, layer };
});

const insert = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO agent_feedback ${sql.insert({
      id,
      thread_id: "thread:source",
      run_id: null,
      created_at: `2026-12-01T00:00:0${id.slice(1)}.000Z`,
      kind: "bug",
      subject: "t3_thread_read",
      expected: "Items for a completed thread.",
      actual: "No items.",
      workaround: "",
      user_requested: 0,
      trace: null,
      source: "mcp",
    })}`;
  });

const analyzedBy = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly id: string; readonly threadId: string | null }>`
    SELECT f.id, a.thread_id AS "threadId" FROM agent_feedback f
    LEFT JOIN fork_agent_feedback_analysis a ON a.report_id = f.id ORDER BY f.id`;
  return Object.fromEntries(rows.map((row) => [row.id, row.threadId]));
});

it.effect("hands new reports to one analysis thread per interval, and nothing else", () =>
  Effect.gen(function* () {
    const { settings, launches, layer } = yield* harness;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const start = "2026-12-01T00:01:00.000Z";
      yield* TestClock.setTime(Date.parse(start));
      yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
        thread_id: "thread:source",
        project_id: projectId,
        title: "Source",
        default_provider: "codex",
        provider_instance_id: "work-codex",
        runtime_mode: "full-access",
        interaction_mode: "default",
        created_at: start,
        updated_at: start,
        payload_json: "{}",
      })}`;
      const call = (id: string, toolName: string, updatedAt: string) => ({
        turn_item_id: id,
        thread_id: "thread:source",
        ordinal: 0,
        type: "dynamic_tool",
        status: "failed",
        updated_at: updatedAt,
        payload_json: JSON.stringify({ toolName, output: "Invalid parameters" }),
      });
      const since = "2026-12-01T00:00:01.000Z";
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items ${sql.insert([
        call("before", "t3-code.too_early", "2026-12-01T00:00:00.999Z"),
        call("first", "t3-code.t3_dispatch", since),
        call("second", "mcp__t3-code__t3_dispatch", since),
        call("other", "mcpXXt3-codeXXt3_dispatch", since),
        { ...call("broken", "t3-code.t3_dispatch", since), payload_json: "{" },
        { ...call("ok", "t3-code.t3_dispatch", since), status: "completed" },
        ...[
          { exitCode: 0, output: "success" },
          { exitCode: "missing", output: "unrelated" },
          "partial response with exitCode",
          { exitCode: 1, output: "Usage: private" },
          JSON.stringify({ exitCode: 2, output: "unknown argument private" }),
          { structuredContent: { exitCode: 124, output: "private" } },
          {
            content: [
              { type: "text", text: JSON.stringify({ exitCode: 1, output: "no results" }) },
            ],
          },
        ].map((output, i) => ({
          ...call(`host-${i}`, "", since),
          status: "completed",
          payload_json: JSON.stringify({ toolName: "t3-code.t3_shared_query", output }),
        })),
        { ...call("shell", "t3-code.t3_dispatch", since), type: "command_execution" },
      ])}`;
      // Failures alone never start an analysis.
      yield* checkFeedbackAnalysis();
      expect(yield* Ref.get(launches)).toEqual([]);

      yield* insert("r1");
      yield* insert("r2");
      yield* checkFeedbackAnalysis();
      const [first] = yield* Ref.get(launches);
      expect(first).toMatchObject({
        projectId,
        modelSelection: model,
        workspaceStrategy: { type: "root" },
        createdBy: "system",
        creationSource: "server",
      });
      expect(first?.initialMessage?.text).toContain('"id":"r1"');
      expect(first?.initialMessage?.text).toContain('"id":"r2"');
      expect(first?.initialMessage?.text).toContain(
        '[2,1,"t3_dispatch","work-codex","Invalid parameters"]',
      );
      expect(first?.initialMessage?.text).toContain("2 failed T3 tool calls");
      expect(first?.initialMessage?.text).toContain("4 nonzero shared tool exits");
      expect(first?.initialMessage?.text).toContain("timeout");
      expect(first?.initialMessage?.text).not.toContain("private");
      expect(first?.initialMessage?.text).not.toContain("too_early");
      expect(first?.initialMessage?.text).not.toContain("mcpXX");
      expect(yield* analyzedBy).toEqual({ r1: "thread:analysis:1", r2: "thread:analysis:1" });

      // A new report within the week waits, however often the check runs.
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items ${sql.insert(
        call("next", "t3-code.t3_shared_query", start),
      )}`;
      yield* insert("r3");
      yield* TestClock.adjust("6 days");
      yield* checkFeedbackAnalysis();
      expect(yield* Ref.get(launches)).toHaveLength(1);

      // A week after the last one, the next takes only what is new.
      yield* TestClock.adjust("1 day");
      yield* checkFeedbackAnalysis();
      const [, second] = yield* Ref.get(launches);
      expect(second?.initialMessage?.text).toContain('"id":"r3"');
      expect(second?.initialMessage?.text).not.toContain('"id":"r1"');
      expect(second?.initialMessage?.text).toContain("t3_shared_query");
      expect(second?.initialMessage?.text).not.toContain("t3_dispatch");
      expect(yield* analyzedBy).toMatchObject({ r3: "thread:analysis:2" });

      // Daily makes the next one due a day later.
      yield* Ref.update(settings, (current) => ({
        ...current,
        agentFeedback: { ...current.agentFeedback, analysisInterval: "daily" as const },
      }));
      yield* insert("r4");
      yield* TestClock.adjust("1 day");
      yield* checkFeedbackAnalysis();
      expect(yield* Ref.get(launches)).toHaveLength(3);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("starts nothing while off, with no project, or without a model", () =>
  Effect.gen(function* () {
    const { settings, project, launches, layer } = yield* harness;
    yield* Effect.gen(function* () {
      yield* insert("r1");
      const setFeedback = (
        agentFeedback: Partial<(typeof DEFAULT_SERVER_SETTINGS)["agentFeedback"]>,
      ) =>
        Ref.update(settings, (current) => ({
          ...current,
          agentFeedback: { ...current.agentFeedback, ...agentFeedback },
        }));

      yield* setFeedback({ mode: "off" });
      yield* checkFeedbackAnalysis();
      yield* setFeedback({ mode: "on-request", analysisProjectId: null });
      yield* checkFeedbackAnalysis();
      yield* setFeedback({ analysisProjectId: projectId });
      // The chosen project was removed.
      yield* Ref.set(project, Option.none());
      yield* checkFeedbackAnalysis();
      yield* Ref.set(
        project,
        Option.some({
          id: projectId,
          title: "t3code",
          workspaceRoot: "/home/user/t3code",
        } as Project),
      );
      yield* Ref.update(settings, (current) => ({ ...current, defaultModelSelection: null }));
      yield* checkFeedbackAnalysis();
      expect(yield* Ref.get(launches)).toEqual([]);
      expect(yield* analyzedBy).toEqual({ r1: null });

      yield* Ref.update(settings, (current) => ({ ...current, defaultModelSelection: model }));
      yield* checkFeedbackAnalysis();
      expect(yield* analyzedBy).toEqual({ r1: "thread:analysis:1" });
    }).pipe(Effect.provide(layer));
  }),
);
