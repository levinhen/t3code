import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ClaudeProviderCapabilitiesV2 } from "./Adapters/ClaudeAdapterV2.ts";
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
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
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
const parentThreadId = ThreadId.make("thread:fork-sub-report-parent");

it.effect("a sub that ends without its report is asked once, and its report is its result", () =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace("fork-sub-report");
    const turns: Array<{
      readonly turn: ProviderAdapter.ProviderAdapterV2TurnInput;
      readonly events: Queue.Queue<ProviderAdapter.ProviderAdapterV2Event>;
    }> = [];
    const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
      instanceId,
      driver,
      getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: (session) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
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
              capabilities: ClaudeProviderCapabilitiesV2,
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
    const layerTest = ProviderReplayHarness.layerWithRegistry(
      { name: "fork-sub-report" },
      ProviderAdapterRegistry.layerSingle(adapter),
      { runEffectWorker: false, runContinuationWorker: true },
    );

    return yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
        orchestrator.streamDomainEvents.pipe(
          Stream.filter(predicate),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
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
        projectId: ProjectId.make("project:fork-sub-report"),
        title: "Parent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
        createdBy: "user",
        creationSource: "web",
      });
      const parentRunning = yield* watch(
        (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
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
        outputSchema: subReportSchema("What changed."),
        createdBy: "agent",
        creationSource: "mcp",
      });
      const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
      const childThreadId = task.childThreadId!;

      yield* turnStarted(childThreadId, 1);
      const first = yield* endTurn(childThreadId);
      assert.isDefined(first.outputSchema);

      // The turn ended without the report, so the child is asked once more and the task waits.
      yield* turnStarted(childThreadId, 2);
      const child = yield* orchestrator.getThreadProjection(childThreadId);
      const request = child.runs.find((run) => run.ordinal === 2)!;
      assert.equal(request.userMessageId, subReportRequest(first).messageId);
      assert.deepEqual(request.outputSchema, first.outputSchema);
      assert.equal(
        (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]?.status,
        "running",
      );

      yield* orchestrator.dispatch({
        type: "run.output.submit",
        commandId: CommandId.make("submit-report"),
        threadId: childThreadId,
        runId: request.id,
        value: { status: "done", report: "Changed two files." },
      });
      yield* endTurn(childThreadId);

      const settled = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0];
      assert.equal(settled?.status, "completed");
      assert.equal(settled?.result, "Status: done\n\nChanged two files.");
      assert.equal(
        (yield* orchestrator.getThreadProjection(childThreadId)).runs.length,
        2,
        "a run that was asked again is not asked a third time",
      );
    }).pipe(Effect.provide(layerTest));
  }),
);
