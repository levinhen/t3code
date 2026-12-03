import { expect, it } from "@effect/vitest";
import {
  type AgentFeedbackMode,
  DEFAULT_SERVER_SETTINGS,
  type Project,
  ProjectId,
  ProviderInstanceId,
  type ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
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

const harness = Effect.gen(function* () {
  const settings = yield* Ref.make<ServerSettings>({
    ...DEFAULT_SERVER_SETTINGS,
    defaultModelSelection: model,
    agentFeedback: {
      mode: "auto" as AgentFeedbackMode,
      analysisProjectId: projectId as ProjectId | null,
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
      // No reports: nothing starts.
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
      expect(yield* analyzedBy).toEqual({ r1: "thread:analysis:1", r2: "thread:analysis:1" });

      // A new report within the week waits, however often the check runs.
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
