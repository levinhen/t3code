import { assert, it } from "@effect/vitest";
import { CommandId, EventId, MessageId, NodeId, ProjectId, ProviderSessionId, ProviderThreadId, RunAttemptId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as HotSwapMcpDrain from "../providerKeeper/hotSwapMcpDrain.ts";
import {
  isServerApprovalRequestId,
  makeServerApprovalNodeId,
  makeServerApprovalRequestId,
  requestThreadApproval,
} from "./ServerApprovalRequest.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("antigravity");
const modelSelection = { instanceId, model: "gemini-4-neon" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("antigravity"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for server approval controls"),
} as ProviderAdapter.ProviderAdapter["Service"];

const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  NodeCrypto.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "server-approval-request" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const now = DateTime.makeUnsafe("2026-12-09T06:00:00.000Z");

const setupActiveThread = Effect.fn("test.setupActiveThread")(function* (suffix: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projectId = ProjectId.make(`project:server-approval:${suffix}`);
  const threadId = ThreadId.make(`thread:server-approval:${suffix}`);
  const sessionId = ProviderSessionId.make(`session:server-approval:${suffix}`);
  const providerThreadId = ProviderThreadId.make(`provider-thread:server-approval:${suffix}`);
  const runId = RunId.make(`run:server-approval:${suffix}`);
  const attemptId = RunAttemptId.make(`attempt:server-approval:${suffix}`);
  const rootNodeId = NodeId.make(`node:server-approval:root:${suffix}`);
  const messageId = MessageId.make(`message:server-approval:${suffix}`);

  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${suffix}`),
    threadId,
    projectId,
    title: "Server approval test",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* projections.apply({
    id: EventId.make(`session:${suffix}`),
    type: "provider-session.attached",
    threadId,
    occurredAt: now,
    payload: {
      id: sessionId,
      driver: adapter.driver,
      providerInstanceId: instanceId,
      status: "ready",
      cwd: "/repo",
      model: modelSelection.model,
      capabilities: CodexProviderCapabilities,
      createdAt: now,
      updatedAt: now,
      lastError: null,
    },
  });
  yield* projections.apply({
    id: EventId.make(`provider-thread:${suffix}`),
    type: "provider-thread.updated",
    threadId,
    occurredAt: now,
    payload: {
      id: providerThreadId,
      driver: adapter.driver,
      providerInstanceId: instanceId,
      providerSessionId: sessionId,
      appThreadId: threadId,
      ownerNodeId: null,
      nativeThreadRef: { driver: adapter.driver, nativeId: `native:${suffix}`, strength: "strong" },
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
    },
  });
  yield* projections.apply({
    id: EventId.make(`run:${suffix}`),
    type: "run.created",
    threadId,
    occurredAt: now,
    payload: {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId: instanceId,
      modelSelection,
      providerThreadId,
      userMessageId: messageId,
      rootNodeId,
      activeAttemptId: attemptId,
      status: "running",
      requestedAt: now,
      startedAt: now,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    },
  });
  yield* projections.apply({
    id: EventId.make(`root-node:${suffix}`),
    type: "node.updated",
    threadId,
    runId,
    nodeId: rootNodeId,
    occurredAt: now,
    payload: {
      id: rootNodeId,
      threadId,
      runId,
      parentNodeId: null,
      rootNodeId,
      kind: "root_turn",
      status: "running",
      countsForRun: true,
      providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: now,
      completedAt: null,
    },
  });

  const threads = {
    getThreadRecords: orchestrator.getThreadRecords,
    dispatch: orchestrator.dispatch,
    streamStoredEventsFrom: orchestrator.streamStoredEventsFrom,
  };
  return { threadId, sessionId, runId, rootNodeId, threads, orchestrator, projections };
});

const waitForPendingRequest = (
  orchestrator: Orchestrator.OrchestratorV2Shape,
  projections: ProjectionStore.ProjectionStoreV2Shape,
  threadId: ThreadId,
) =>
  Effect.gen(function* () {
    const matched = yield* orchestrator
      .streamStoredEventsFrom({ threadId, eventType: "runtime-request.updated" })
      .pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "runtime-request.updated" && event.payload.status === "pending",
        ),
        Stream.runHead,
      );
    const pending = Option.getOrUndefined(matched);
    if (pending === undefined || pending.event.type !== "runtime-request.updated") {
      return yield* Effect.die("Missing pending server approval request");
    }
    const records = yield* projections.getThreadRecords(threadId, [
      "runtimeRequests",
      "turnItems",
      "nodes",
    ]);
    return { pending: pending.event.payload, records };
  });

it.effect(
  "approves a server-owned request through runtime-request.respond without enqueuing a provider effect",
  () =>
    Effect.gen(function* () {
      const { threadId, sessionId, rootNodeId, threads, orchestrator, projections } =
        yield* setupActiveThread("approve");
      const outbox = yield* EffectOutbox.EffectOutboxV2;

      const waiter = yield* Effect.forkChild(
        requestThreadApproval({
          threads,
          threadId,
          providerInstanceId: instanceId,
          providerSessionId: sessionId,
          prompt: "POST https://example.test/api/deploy",
          appName: "remote.action",
          reason: "Deploy build",
        }),
      );

      const { pending, records } = yield* waitForPendingRequest(
        orchestrator,
        projections,
        threadId,
      );
      assert.isTrue(isServerApprovalRequestId(pending.id));
      assert.strictEqual(pending.kind, "mcp-elicitation");
      assert.deepEqual(pending.responseCapability, { type: "live", providerSessionId: sessionId });

      const item = records.turnItems.find(
        (candidate) => candidate.type === "approval_request" && candidate.requestId === pending.id,
      );
      assert.isDefined(item);
      if (item?.type === "approval_request") {
        assert.strictEqual(item.prompt, "POST https://example.test/api/deploy");
        assert.strictEqual(item.appName, "remote.action");
        assert.strictEqual(item.reason, "Deploy build");
        assert.deepEqual(
          item.options?.map((option) => option.decision),
          ["decline", "accept"],
        );
      }

      const shellWhileWaiting = yield* projections.getThreadShell(threadId);
      assert.strictEqual(shellWhileWaiting?.pendingRuntimeRequest?.id, pending.id);

      yield* orchestrator.dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make("respond:approve"),
        threadId,
        requestId: pending.id,
        decision: "accept",
      });

      const outcome = yield* Fiber.join(waiter);
      assert.deepEqual(outcome, { status: "approved" });

      const after = yield* projections.getThreadRecords(threadId, [
        "runtimeRequests",
        "turnItems",
        "nodes",
      ]);
      const resolvedRequest = after.runtimeRequests.find(
        (candidate) => candidate.id === pending.id,
      );
      assert.strictEqual(resolvedRequest?.status, "resolved");
      assert.strictEqual(resolvedRequest?.decision, "accept");

      // The run's root node must stay running; only the child approval node completes.
      const rootNode = after.nodes.find((candidate) => candidate.id === rootNodeId);
      assert.strictEqual(rootNode?.status, "running");
      const approvalNode = after.nodes.find((candidate) => candidate.id === pending.nodeId);
      assert.strictEqual(approvalNode?.status, "completed");

      const shellAfter = yield* projections.getThreadShell(threadId);
      assert.isNull(shellAfter?.pendingRuntimeRequest);

      // No provider delivery effect is enqueued for server-owned approvals.
      const respondEffects = yield* outbox.listByCommandId(CommandId.make("respond:approve"));
      assert.deepEqual(respondEffects, []);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("declines a server-owned request when the user clicks Decline", () =>
  Effect.gen(function* () {
    const { threadId, sessionId, threads, orchestrator, projections } =
      yield* setupActiveThread("decline");

    const waiter = yield* Effect.forkChild(
      requestThreadApproval({
        threads,
        threadId,
        providerInstanceId: instanceId,
        providerSessionId: sessionId,
        prompt: "DELETE https://example.test/api/item/1",
        appName: "remote.action",
      }),
    );

    const { pending } = yield* waitForPendingRequest(orchestrator, projections, threadId);
    yield* orchestrator.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make("respond:decline"),
      threadId,
      requestId: pending.id,
      decision: "decline",
    });

    const outcome = yield* Fiber.join(waiter);
    assert.deepEqual(outcome, { status: "declined" });

    const after = yield* projections.getThreadRecords(threadId, ["runtimeRequests", "turnItems"]);
    assert.strictEqual(
      after.runtimeRequests.find((candidate) => candidate.id === pending.id)?.status,
      "resolved",
    );
    assert.strictEqual(
      after.turnItems.find(
        (candidate) => candidate.type === "approval_request" && candidate.requestId === pending.id,
      )?.status,
      "cancelled",
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("cancels the approval card when the run terminates while waiting", () =>
  Effect.gen(function* () {
    const { threadId, sessionId, runId, threads, orchestrator, projections } =
      yield* setupActiveThread("run-ended");
    const eventSink = yield* EventSink.EventSinkV2;

    const waiter = yield* Effect.forkChild(
      requestThreadApproval({
        threads,
        threadId,
        providerInstanceId: instanceId,
        providerSessionId: sessionId,
        prompt: "POST https://example.test/api/write",
        appName: "remote.action",
      }),
    );

    const { pending } = yield* waitForPendingRequest(orchestrator, projections, threadId);
    const run = (yield* projections.getThreadRecords(threadId, ["runs"])).runs.find(
      (candidate) => candidate.id === runId,
    )!;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("run-ended:interrupted"),
          type: "run.updated",
          threadId,
          runId,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: { ...run, status: "interrupted", completedAt: now },
        },
      ],
    });

    const outcome = yield* Fiber.join(waiter);
    assert.deepEqual(outcome, { status: "cancelled" });

    const after = yield* projections.getThreadRecords(threadId, ["runtimeRequests", "turnItems"]);
    const cancelledRequest = after.runtimeRequests.find((candidate) => candidate.id === pending.id);
    assert.strictEqual(cancelledRequest?.status, "cancelled");
    assert.strictEqual(cancelledRequest?.responseCapability.type, "not_resumable");
    const cancelledItem = after.turnItems.find(
      (candidate) => candidate.type === "approval_request" && candidate.requestId === pending.id,
    );
    assert.strictEqual(cancelledItem?.status, "cancelled");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("closes the pending approval card when the waiting call is interrupted", () =>
  Effect.gen(function* () {
    const { threadId, sessionId, threads, orchestrator, projections } =
      yield* setupActiveThread("abort");

    const waiter = yield* Effect.forkChild(
      requestThreadApproval({
        threads,
        threadId,
        providerInstanceId: instanceId,
        providerSessionId: sessionId,
        prompt: "POST https://example.test/api/abort",
        appName: "remote.action",
      }),
    );

    const { pending } = yield* waitForPendingRequest(orchestrator, projections, threadId);
    yield* Fiber.interrupt(waiter);

    const after = yield* projections.getThreadRecords(threadId, ["runtimeRequests", "turnItems"]);
    const cancelledRequest = after.runtimeRequests.find((candidate) => candidate.id === pending.id);
    assert.strictEqual(cancelledRequest?.status, "cancelled");
    assert.strictEqual(cancelledRequest?.responseCapability.type, "not_resumable");
    const cancelledItem = after.turnItems.find(
      (candidate) => candidate.type === "approval_request" && candidate.requestId === pending.id,
    );
    assert.strictEqual(cancelledItem?.status, "cancelled");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("cancels the approval card and returns timed_out when the timeout elapses", () =>
  Effect.gen(function* () {
    const { threadId, sessionId, threads, orchestrator, projections } =
      yield* setupActiveThread("timeout");

    const waiter = yield* Effect.forkChild(
      requestThreadApproval({
        threads,
        threadId,
        providerInstanceId: instanceId,
        providerSessionId: sessionId,
        prompt: "POST https://example.test/api/timeout",
        appName: "remote.action",
        timeoutMs: 1_000,
      }),
    );

    const { pending } = yield* waitForPendingRequest(orchestrator, projections, threadId);
    yield* TestClock.adjust("2 seconds");

    const outcome = yield* Fiber.join(waiter);
    assert.deepEqual(outcome, { status: "timed_out" });

    const after = yield* projections.getThreadRecords(threadId, ["runtimeRequests", "turnItems"]);
    const cancelledRequest = after.runtimeRequests.find((candidate) => candidate.id === pending.id);
    assert.strictEqual(cancelledRequest?.status, "cancelled");
    assert.strictEqual(cancelledRequest?.responseCapability.type, "not_resumable");
    const cancelledItem = after.turnItems.find(
      (candidate) => candidate.type === "approval_request" && candidate.requestId === pending.id,
    );
    assert.strictEqual(cancelledItem?.status, "cancelled");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("rejects non-server request ids on approval_request.record", () =>
  Effect.gen(function* () {
    const { threadId, sessionId, runId, rootNodeId, orchestrator } =
      yield* setupActiveThread("forged-id");
    const exit = yield* orchestrator
      .dispatch({
        type: "approval_request.record",
        commandId: CommandId.make("forged:pending"),
        threadId,
        runId,
        parentNodeId: rootNodeId,
        nodeId: makeServerApprovalNodeId("forged"),
        requestId: RuntimeRequestId.make("runtime-request:provider:1"),
        providerSessionId: sessionId,
        requestKind: "mcp-elicitation",
        prompt: "forged",
        approvalStatus: "pending",
      })
      .pipe(Effect.exit);
    assert.strictEqual(exit._tag, "Failure");
    assert.isTrue(isServerApprovalRequestId(makeServerApprovalRequestId("valid")));
  }).pipe(Effect.provide(layerTest)),
);

it.effect("cancels the approval card and returns restarting immediately when hot-swap drain begins", () =>
  Effect.gen(function* () {
    const drain = yield* HotSwapMcpDrain.make();
    const { threadId, sessionId, threads, orchestrator, projections } =
      yield* setupActiveThread("hot-swap-drain");

    const waiter = yield* Effect.forkChild(
      requestThreadApproval({
        threads,
        threadId,
        providerInstanceId: instanceId,
        providerSessionId: sessionId,
        prompt: "POST https://example.test/api/hot-swap",
        appName: "remote.action",
        timeoutMs: 60_000,
      }).pipe(Effect.provideService(HotSwapMcpDrain.HotSwapMcpDrain, drain)),
    );

    const { pending } = yield* waitForPendingRequest(orchestrator, projections, threadId);
    yield* drain.beginDrain({ timeoutMs: 5_000 });

    const outcome = yield* Fiber.join(waiter);
    assert.strictEqual(outcome.status, "restarting");

    const after = yield* projections.getThreadRecords(threadId, ["runtimeRequests", "turnItems"]);
    const cancelledRequest = after.runtimeRequests.find((candidate) => candidate.id === pending.id);
    assert.strictEqual(cancelledRequest?.status, "cancelled");
    assert.strictEqual(cancelledRequest?.responseCapability.type, "not_resumable");

    // A new call after draining started refuses immediately without opening a card.
    const immediate = yield* requestThreadApproval({
      threads,
      threadId,
      providerInstanceId: instanceId,
      providerSessionId: sessionId,
      prompt: "POST https://example.test/api/already-draining",
      appName: "remote.action",
    }).pipe(Effect.provideService(HotSwapMcpDrain.HotSwapMcpDrain, drain));
    assert.strictEqual(immediate.status, "restarting");
  }).pipe(Effect.provide(layerTest)),
);
