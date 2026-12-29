import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import WorkflowsMigration from "../persistence/Migrations/110_Workflows.ts";
import WorkflowSkippedRunsMigration from "../persistence/Migrations/113_WorkflowSkippedRuns.ts";
import WorkflowRunTagsMigration from "../persistence/Migrations/115_WorkflowRunTags.ts";
import WorkflowMailSenderMigration from "../persistence/Migrations/117_WorkflowMailSender.ts";
import WorkflowPoolsMigration from "../persistence/Migrations/118_WorkflowPools.ts";
import WorkflowRunSubjectMigration from "../persistence/Migrations/119_WorkflowRunSubject.ts";
import WorkflowOpenedRunReceiptsMigration from "../persistence/Migrations/122_WorkflowOpenedRunReceipts.ts";
import WorkflowRunTagIndexMigration from "../persistence/Migrations/123_WorkflowRunTagIndex.ts";
import WorkflowRunResultPreviewsMigration from "../persistence/Migrations/131_WorkflowRunResultPreviews.ts";
import WorkflowStepMessageMigration from "../persistence/Migrations/182_WorkflowStepMessage.ts";
import { workflow } from "./workflow.ts";
import { WorkflowAgentError, WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import { unavailable, WorkflowForge } from "./WorkflowForge.ts";
import {
  fingerprintOf,
  redactedForApproval,
  sharedAction,
  SharedActionResult,
} from "./workflowSharedAction.ts";
import { WorkflowSharedTools, WorkflowSharedToolsError } from "./WorkflowSharedTools.ts";
import * as Workflows from "./Workflows.ts";
import type { WorkflowRun } from "./WorkflowStore.ts";

const ROOT = "/repo/app";
const APP = Effect.succeed({ label: "Laptop", sessionId: "session-1" });

type Call = Parameters<WorkflowSharedTools["Service"]["call"]>[0];

/** The bridge as the test scripts it: every call is kept, and `action` says how a write ends. */
const fakeShared = () => {
  const calls: Array<Call> = [];
  const state = {
    action: (_call: Call) =>
      Effect.succeed({ output: '{"iid": 12}', exitCode: 0, truncated: false }) as ReturnType<
        WorkflowSharedTools["Service"]["call"]
      >,
    registered: true,
  };
  const service = WorkflowSharedTools.of({
    projectRoot: ({ project }) =>
      state.registered && project !== "elsewhere"
        ? Effect.succeed(ROOT)
        : Effect.fail(
            new WorkflowSharedToolsError({
              reason: `Shared tools are not opened to the project at ${project ?? ROOT}.`,
            }),
          ),
    call: (call) =>
      Effect.suspend(() => {
        calls.push(call);
        return call.mode === "preview"
          ? Effect.succeed({
              output: `Approve remote write\nTool: ${String(call.input.arguments.tool)}`,
              exitCode: 0,
              truncated: false,
            })
          : state.action(call);
      }),
  });
  return { calls, state, service, actions: () => calls.filter((call) => call.mode === "action") };
};

// What a run's arguments are read from, so a test can change them between two passes over it.
const current = { title: "Fix login" };

const definitions = [
  workflow(
    "ship",
    {
      version: 1,
      payload: Schema.Struct({
        operation: Schema.String,
        project: Schema.optional(Schema.String),
        timeout: Schema.optional(Schema.Literal("1 minute")),
        token: Schema.optional(Schema.String),
      }),
      returns: SharedActionResult,
    },
    (payload) =>
      sharedAction("ship", {
        operation: payload.operation,
        arguments:
          payload.operation === "remote.action"
            ? { server: "forge-write", tool: "create_mr", params: { title: current.title } }
            : {
                domain: "saas",
                targets: [{ service: "api", commit: "ed048317" }],
                dry_run: false,
                ...(payload.token === undefined ? {} : { token: payload.token }),
              },
        reason: "Open the reviewed change for merge",
        ...(payload.project === undefined ? {} : { project: payload.project }),
        ...(payload.timeout === undefined ? {} : { timeout: payload.timeout }),
      }),
  ),
];

const noAgents = WorkflowAgents.of({
  start: () => Effect.fail(new WorkflowAgentError({ reason: "no agents here" })),
  result: () => Effect.fail(new WorkflowAgentError({ reason: "no agents here" })),
  interrupt: () => Effect.succeed("ended" as const),
});

const harness = Effect.fnUntraced(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-shared-action-" });
  const database = NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") });
  yield* Effect.provide(
    Effect.andThen(WorkflowsMigration, WorkflowSkippedRunsMigration).pipe(
      Effect.andThen(WorkflowRunTagsMigration),
      Effect.andThen(WorkflowMailSenderMigration),
      Effect.andThen(WorkflowPoolsMigration),
      Effect.andThen(WorkflowRunSubjectMigration),
      Effect.andThen(WorkflowOpenedRunReceiptsMigration),
      Effect.andThen(WorkflowRunTagIndexMigration),
      Effect.andThen(WorkflowRunResultPreviewsMigration),
      Effect.andThen(WorkflowStepMessageMigration),
    ),
    database,
  );
  const shared = fakeShared();
  const engine = WorkflowEngine.layer(definitions).pipe(
    Layer.provide(Layer.succeed(WorkflowAgents, noAgents)),
    Layer.provide(Layer.succeed(WorkflowForge, unavailable)),
    Layer.provide(Layer.succeed(WorkflowSharedTools, shared.service)),
    Layer.provide(database),
    Layer.provide(NodeCrypto.layer),
  );
  // One database file, so a second boot is the server after a restart.
  const boot = <A, E>(use: Effect.Effect<A, E, Workflows.Workflows>) =>
    Effect.raceFirst(
      Effect.scoped(Effect.provide(use, engine)),
      Effect.forever(TestClock.adjust("1 second")),
    );
  return { shared, boot };
});

const asking = (run: WorkflowRun) => run.status === "waiting" && run.detail === "ship";
const ended = (run: WorkflowRun) => run.status === "completed";

const startShip = (payload: Record<string, string>) =>
  Effect.flatMap(Workflows.Workflows, (workflows) =>
    workflows.start("ship", payload, { idempotencyKey: JSON.stringify(payload) }),
  );

const resultOf = (runId: string) =>
  Effect.flatMap(Workflows.Workflows, (workflows) =>
    Effect.map(workflows.waitFor(runId, ended), (run) => run.result as SharedActionResult),
  );

const test = <A, E>(
  name: string,
  body: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
) => it.effect(name, () => body.pipe(Effect.provide(NodeServices.layer), Effect.scoped));

test(
  "a remote write waits for the app's approval, shows the bridge's preview, and is sent once",
  Effect.gen(function* () {
    const { shared, boot } = yield* harness();
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* startShip({ operation: "remote.action" });
        yield* workflows.waitFor(runId, asking);
        // Asked, and nothing written yet.
        assert.deepStrictEqual(shared.actions(), []);
        const [question] = yield* workflows.questions;
        assert.isDefined(question);
        const data = (question!.request as { data: Record<string, string> }).data;
        assert.equal(data.body, "Approve remote write\nTool: create_mr");
        assert.equal(data.project, ROOT);
        assert.equal(
          data.fingerprint,
          fingerprintOf({
            operation: "remote.action",
            arguments: { server: "forge-write", tool: "create_mr", params: { title: "Fix login" } },
            reason: "Open the reviewed change for merge",
            root: ROOT,
          }),
        );
        yield* workflows.answer(runId, "ship", { choice: "Approve" }, APP);
        const result = yield* resultOf(runId);
        assert.deepStrictEqual(result, {
          outcome: "done",
          output: '{"iid": 12}',
          exitCode: 0,
          truncated: false,
        });
        const { steps } = yield* workflows.get(runId);
        assert.deepStrictEqual(
          steps.map((step) => [step.name, step.status]),
          [
            ["ship:prepare", "completed"],
            ["ship", "completed"],
            ["ship:send", "completed"],
          ],
        );
      }),
    );
    assert.deepStrictEqual(shared.actions(), [
      {
        mode: "action",
        root: ROOT,
        input: {
          operation: "remote.action",
          arguments: { server: "forge-write", tool: "create_mr", params: { title: "Fix login" } },
          reason: "Open the reviewed change for merge",
        },
      },
    ]);
  }),
);

test(
  "a local write is approved from a redacted view of its arguments, and a failure is not retried",
  Effect.gen(function* () {
    const { shared, boot } = yield* harness();
    shared.state.action = () =>
      Effect.succeed({ output: '{"outcome":"blocked"}', exitCode: 2, truncated: false });
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* startShip({ operation: "cd.release", token: "s3cr3t-value" });
        yield* workflows.waitFor(runId, asking);
        const [question] = yield* workflows.questions;
        assert.isDefined(question);
        const body = (question!.request as { data: { body: string } }).data.body;
        assert.include(body, "Operation: cd.release");
        assert.include(body, '"service": "api"');
        assert.notInclude(body, "s3cr3t-value");
        // The local preview is T3's own: the bridge saw nothing before the approval.
        assert.deepStrictEqual(shared.calls, []);
        yield* workflows.answer(runId, "ship", { choice: "Approve" }, APP);
        assert.deepStrictEqual(yield* resultOf(runId), {
          outcome: "failed",
          output: '{"outcome":"blocked"}',
          exitCode: 2,
          truncated: false,
        });
      }),
    );
    // The approved arguments are sent as they are, not as they were shown.
    assert.equal(shared.actions().length, 1);
    assert.equal(shared.actions()[0]?.input.arguments.token, "s3cr3t-value");
  }),
);

test(
  "a rejection, a timeout, or an answer from outside the app sends nothing",
  Effect.gen(function* () {
    const { shared, boot } = yield* harness();
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const rejected = yield* startShip({ operation: "remote.action" });
        yield* workflows.waitFor(rejected.runId, asking);
        yield* workflows.answer(rejected.runId, "ship", { choice: "Reject", reason: "wrong" }, APP);
        const no = yield* resultOf(rejected.runId);
        assert.equal(no.outcome, "not_approved");
        assert.include("detail" in no ? no.detail : "", "rejected (wrong)");

        // An agent answers through the CLI, which has no client session of the app.
        const byAgent = yield* startShip({ operation: "cd.release" });
        yield* workflows.waitFor(byAgent.runId, asking);
        yield* workflows.signal(
          { runId: byAgent.runId, wait: "ship" },
          { choice: "Approve", answeredBySession: "forged" },
          { id: "cli-1", answeredBy: "thread t1" },
        );
        const agentAnswer = yield* resultOf(byAgent.runId);
        assert.deepStrictEqual(
          [agentAnswer.outcome, "answeredBy" in agentAnswer ? agentAnswer.answeredBy : undefined],
          ["not_approved", "thread t1"],
        );

        const late = yield* startShip({ operation: "remote.action", timeout: "1 minute" });
        const timedOut = yield* resultOf(late.runId);
        assert.equal(timedOut.outcome, "not_approved");
        assert.include("detail" in timedOut ? timedOut.detail : "", "timed out");
      }),
    );
    assert.deepStrictEqual(shared.actions(), []);
  }),
);

test(
  "a project the host has not opened is refused before anyone is asked",
  Effect.gen(function* () {
    const { shared, boot } = yield* harness();
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* startShip({ operation: "remote.action", project: "elsewhere" });
        const result = yield* resultOf(runId);
        assert.equal(result.outcome, "refused");
        assert.deepStrictEqual(yield* workflows.questions, []);
      }),
    );
    assert.deepStrictEqual(shared.calls, []);
  }),
);

test(
  "a project closed after the approval stops the write",
  Effect.gen(function* () {
    const { shared, boot } = yield* harness();
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* startShip({ operation: "remote.action" });
        yield* workflows.waitFor(runId, asking);
        shared.state.registered = false;
        yield* workflows.answer(runId, "ship", { choice: "Approve" }, APP);
        assert.equal((yield* resultOf(runId)).outcome, "refused");
      }),
    );
    assert.deepStrictEqual(shared.actions(), []);
  }),
);

test(
  "a write whose end was not seen is unconfirmed and never sent again, also after a restart",
  Effect.gen(function* () {
    const { shared, boot } = yield* harness();
    const sending = yield* Deferred.make<void>();
    // The first write hangs, as one does when the server goes down under it.
    shared.state.action = () => Effect.andThen(Deferred.succeed(sending, undefined), Effect.never);
    const runId = yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* startShip({ operation: "remote.action" });
        yield* workflows.waitFor(runId, asking);
        yield* workflows.answer(runId, "ship", { choice: "Approve" }, APP);
        yield* Deferred.await(sending);
        return runId;
      }),
    );
    shared.state.action = () => Effect.die("must not be sent again");
    yield* boot(
      Effect.gen(function* () {
        const result = yield* resultOf(runId);
        assert.equal(result.outcome, "unconfirmed");
        assert.include("detail" in result ? result.detail : "", "not sent again");
      }),
    );
    assert.equal(shared.actions().length, 1);

    // A bridge that times out or answers nothing readable is no answer either.
    const second = yield* harness();
    second.shared.state.action = () =>
      Effect.fail(new WorkflowSharedToolsError({ reason: "The bridge timed out." }));
    yield* second.boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* startShip({ operation: "remote.action" });
        yield* workflows.waitFor(runId, asking);
        yield* workflows.answer(runId, "ship", { choice: "Approve" }, APP);
        const result = yield* resultOf(runId);
        assert.equal(result.outcome, "unconfirmed");
        assert.include("detail" in result ? result.detail : "", "The bridge timed out.");
      }),
    );
    assert.equal(second.shared.actions().length, 1);
  }),
);

test(
  "an approval binds the arguments it was given for",
  Effect.gen(function* () {
    const { shared, boot } = yield* harness();
    const runId = yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* startShip({ operation: "remote.action" });
        yield* workflows.waitFor(runId, asking);
        return runId;
      }),
    );
    // The workflow's file changed while the question was open; the server restarts with it.
    current.title = "Drop the users table";
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        yield* workflows.waitFor(runId, asking);
        yield* workflows.answer(runId, "ship", { choice: "Approve" }, APP);
        const result = yield* resultOf(runId);
        assert.equal(result.outcome, "refused");
        assert.include("detail" in result ? result.detail : "", "not the one that was approved");
      }),
    ).pipe(Effect.ensuring(Effect.sync(() => (current.title = "Fix login"))));
    assert.deepStrictEqual(shared.actions(), []);
  }),
);

it("hides what looks like a credential from the approval", () => {
  assert.deepStrictEqual(
    redactedForApproval({
      api_key: "k",
      nested: [{ Authorization: "x", note: "Bearer abcdefghijkl" }],
      title: "keep",
    }),
    {
      api_key: "<redacted>",
      nested: [{ Authorization: "<redacted>", note: "Bearer <redacted>" }],
      title: "keep",
    },
  );
});
