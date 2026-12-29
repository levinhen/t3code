import { assert, describe, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ProviderThreadId, ProviderTurnId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent, OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import * as EffectWorker from "./EffectWorker.ts";
import {
  owedSubReport,
  subReportRequest,
  subReportSchema,
  subReportState,
  subReportText,
} from "./ForkSubReports.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { checkOutput } from "./runOutput.ts";

const asked = (ordinal: number, output?: unknown, messageId?: string) =>
  ({
    id: RunId.make(`run:${ordinal}`),
    ordinal,
    userMessageId: MessageId.make(messageId ?? `message:${ordinal}`),
    outputSchema: subReportSchema("What changed."),
    ...(output === undefined
      ? {}
      : { output: { value: output, submittedAt: "2026-12-10T00:00:00.000Z" } }),
  }) as unknown as OrchestrationV2Run;

describe("sub reports", () => {
  it.effect("the report schema takes a status and the report, and nothing else", () =>
    Effect.gen(function* () {
      const schema = subReportSchema("Files changed and test results.");
      const ok = yield* checkOutput(schema, '{"status":"partial","report":"Two of three."}');
      assert.isTrue(Result.isSuccess(ok));
      const badStatus = yield* checkOutput(schema, '{"status":"maybe","report":"x"}');
      assert.isTrue(Result.isFailure(badStatus));
      const extra = yield* checkOutput(schema, '{"status":"done","report":"x","more":1}');
      assert.isTrue(Result.isFailure(extra));
    }),
  );

  it("is owed once: a run without it is asked again, the request itself is not", () => {
    const first = asked(1);
    assert.equal(owedSubReport(subReportState([first])), first);
    const request = asked(2, undefined, String(subReportRequest(first).messageId));
    assert.isUndefined(owedSubReport(subReportState([first, request])));
    assert.isUndefined(owedSubReport(subReportState([asked(1, { status: "done", report: "x" })])));
    assert.isUndefined(owedSubReport(subReportState([])));
  });

  it("reads as status and report, or as JSON for another shape", () => {
    assert.equal(
      subReportText({ status: "blocked", report: "No access." }),
      "Status: blocked\n\nNo access.",
    );
    assert.equal(subReportText({ value: 1 }), '{\n  "value": 1\n}');
  });
});

const driver = ProviderDriverKind.make("claudeAgent");
const instanceId = ProviderInstanceId.make("claudeAgent");
const modelSelection = { instanceId, model: "claude-test" };

interface ScriptedTurn {
  readonly turn: ProviderAdapter.ProviderAdapterTurnInput;
  readonly events: Queue.Queue<ProviderAdapter.ProviderAdapterEvent>;
}

/** A provider whose turns run until the test ends them. */
const scriptedProvider = (name: string) =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace(name);
    const turns: Array<ScriptedTurn> = [];
    const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
      instanceId,
      driver,
      getCapabilities: () => Effect.succeed(ClaudeProviderCapabilities),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: (session) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
          return {
            instanceId,
            driver,
            providerSessionId: session.providerSessionId,
            providerSession: {
              id: session.providerSessionId,
              driver,
              providerInstanceId: instanceId,
              status: "ready",
              cwd,
              model: modelSelection.model,
              capabilities: ClaudeProviderCapabilities,
              createdAt: now,
              updatedAt: now,
              lastError: null,
            },
            events: Stream.fromQueue(events),
            ensureThread: ({ threadId }) =>
              Effect.succeed({
                id: ProviderThreadId.make(`provider-thread:${threadId}`),
                driver,
                providerInstanceId: instanceId,
                providerSessionId: session.providerSessionId,
                appThreadId: threadId,
                ownerNodeId: null,
                nativeThreadRef: { driver, nativeId: `native:${threadId}`, strength: "strong" },
                nativeConversationHeadRef: null,
                status: "idle",
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
              }),
            resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
            startTurn: (turn) =>
              Effect.gen(function* () {
                turns.push({ turn, events });
                yield* Queue.offer(events, {
                  type: "provider_turn.updated",
                  driver,
                  providerTurn: {
                    id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                    providerThreadId: turn.providerThread.id,
                    nodeId: turn.rootNodeId,
                    runAttemptId: turn.attemptId,
                    nativeTurnRef: null,
                    ordinal: turn.providerTurnOrdinal,
                    status: "running",
                    startedAt: now,
                    completedAt: null,
                  },
                });
              }),
            steerTurn: () => Effect.die("unused"),
            interruptTurn: () => Effect.void,
            respondToRuntimeRequest: () => Effect.die("unused"),
            readThreadSnapshot: () => Effect.die("unused"),
            rollbackThread: () => Effect.die("unused"),
            forkThread: () => Effect.die("unused"),
          };
        }),
    };
    const layer = ProviderReplayHarness.layerWithRegistry(
      { name },
      ProviderAdapterRegistry.layerSingle(adapter),
      { runEffectWorker: false },
    );
    return { cwd, turns, layer };
  });

/** A running parent turn that has delegated one task. */
const delegateOne = (
  name: string,
  cwd: string,
  turns: ReadonlyArray<ScriptedTurn>,
  outputSchema: Record<string, Schema.Json> | undefined,
) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const parentThreadId = ThreadId.make(`thread:${name}-parent`);
    const settle = Effect.gen(function* () {
      for (let attempt = 0; attempt < 5; attempt++) {
        yield* worker.drain();
        yield* TestClock.adjust("1 second");
      }
    });
    const turnStarted = (threadId: ThreadId, count: number) =>
      Effect.gen(function* () {
        for (let attempt = 0; attempt < 20; attempt++) {
          if (turns.filter((entry) => entry.turn.threadId === threadId).length >= count) return;
          yield* settle;
        }
        assert.fail(`turn ${count} of ${threadId} never started`);
      });
    const endTurn = (threadId: ThreadId) =>
      Effect.gen(function* () {
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const turn = projection.providerTurns.findLast(
          (candidate) => candidate.status === "running",
        )!;
        const run = projection.runs.find(
          (candidate) => candidate.activeAttemptId === turn.runAttemptId,
        )!;
        const entry = turns.findLast((candidate) => candidate.turn.threadId === threadId)!;
        const now = yield* DateTime.now;
        yield* Queue.offer(entry.events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "completed", completedAt: now },
        });
        yield* Queue.offer(entry.events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
          runOrdinal: run.ordinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* settle;
        return run;
      });

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-parent"),
      threadId: parentThreadId,
      projectId: ProjectId.make(`project:${name}`),
      title: "Parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: cwd,
      createdBy: "user",
      creationSource: "web",
    });
    const parentRunning = yield* orchestrator.streamDomainEvents.pipe(
      Stream.filter(
        (event: OrchestrationV2DomainEvent) =>
          event.type === "provider-turn.updated" && event.payload.status === "running",
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped,
    );
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("start-parent"),
      threadId: parentThreadId,
      messageId: MessageId.make("message:start-parent"),
      text: "Delegate a change",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* worker.drain();
    yield* Fiber.join(parentRunning);
    const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;

    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make("delegate"),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task: "Make the change",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      completionWake: "always",
      ...(outputSchema === undefined ? {} : { outputSchema }),
      createdBy: "agent",
      creationSource: "mcp",
    });
    const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
    const childThreadId = task.childThreadId!;
    const tasks = orchestrator
      .getThreadProjection(parentThreadId)
      .pipe(Effect.map((projection) => projection.subagents));
    return { orchestrator, parentThreadId, childThreadId, task, tasks, turnStarted, endTurn };
  });

it.effect("a sub that ends without its report is asked once, and its report is its result", () =>
  Effect.gen(function* () {
    const { cwd, turns, layer } = yield* scriptedProvider("fork-sub-report");
    return yield* Effect.gen(function* () {
      const { orchestrator, childThreadId, tasks, turnStarted, endTurn } = yield* delegateOne(
        "fork-sub-report",
        cwd,
        turns,
        subReportSchema("What changed."),
      );

      yield* turnStarted(childThreadId, 1);
      const first = yield* endTurn(childThreadId);
      assert.isDefined(first.outputSchema);

      // The turn ended without the report, so the child is asked once more and the task waits.
      yield* turnStarted(childThreadId, 2);
      const child = yield* orchestrator.getThreadProjection(childThreadId);
      const request = child.runs.find((run) => run.ordinal === 2)!;
      assert.equal(request.userMessageId, subReportRequest(first).messageId);
      assert.deepEqual(request.outputSchema, first.outputSchema);
      assert.equal((yield* tasks)[0]?.status, "running");

      yield* orchestrator.dispatch({
        type: "run.output.submit",
        commandId: CommandId.make("submit-report"),
        threadId: childThreadId,
        runId: request.id,
        value: { status: "done", report: "Changed two files." },
      });
      yield* endTurn(childThreadId);

      const settled = (yield* tasks)[0];
      assert.equal(settled?.status, "completed");
      assert.equal(settled?.result, "Status: done\n\nChanged two files.");
      assert.equal(
        (yield* orchestrator.getThreadProjection(childThreadId)).runs.length,
        2,
        "a run that was asked again is not asked a third time",
      );
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a follow-up asked for a report waits for the run that asks again", () =>
  Effect.gen(function* () {
    const { cwd, turns, layer } = yield* scriptedProvider("fork-sub-report-follow-up");
    return yield* Effect.gen(function* () {
      const { orchestrator, parentThreadId, childThreadId, task, tasks, turnStarted, endTurn } =
        yield* delegateOne("fork-sub-report-follow-up", cwd, turns, undefined);
      yield* turnStarted(childThreadId, 1);
      yield* endTurn(childThreadId);
      assert.equal((yield* tasks)[0]?.status, "completed");

      // The parent continues the finished sub and asks this time for a report.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("continue-sub"),
        threadId: childThreadId,
        messageId: MessageId.make("message:continue-sub"),
        senderThreadId: parentThreadId,
        text: "Now also update the docs.",
        attachments: [],
        outputSchema: subReportSchema("What changed."),
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "mcp",
      });
      yield* turnStarted(childThreadId, 2);
      const followUp = (yield* tasks).find((candidate) => candidate.id !== task.id)!;
      assert.isDefined(followUp);
      const followUpRun = yield* endTurn(childThreadId);
      assert.equal(followUpRun.delegatedTaskId, followUp.id);

      yield* turnStarted(childThreadId, 3);
      const request = (yield* orchestrator.getThreadProjection(childThreadId)).runs.find(
        (run) => run.ordinal === 3,
      )!;
      assert.equal(request.userMessageId, subReportRequest(followUpRun).messageId);
      assert.equal(
        (yield* tasks).find((candidate) => candidate.id === followUp.id)?.result,
        null,
        "the follow-up waits for the run that asked again",
      );

      yield* orchestrator.dispatch({
        type: "run.output.submit",
        commandId: CommandId.make("submit-follow-up-report"),
        threadId: childThreadId,
        runId: request.id,
        value: { status: "partial", report: "Docs half done." },
      });
      yield* endTurn(childThreadId);
      const settled = (yield* tasks).find((candidate) => candidate.id === followUp.id);
      assert.equal(settled?.status, "completed");
      assert.equal(settled?.result, "Status: partial\n\nDocs half done.");
      assert.equal((yield* orchestrator.getThreadProjection(childThreadId)).runs.length, 3);
    }).pipe(Effect.provide(layer));
  }),
);
