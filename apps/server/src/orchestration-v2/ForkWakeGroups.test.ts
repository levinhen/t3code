import { assert, it } from "@effect/vitest";
import { CommandId, EnvironmentId, EventId, MessageId, NodeId, ProjectId, ProviderThreadId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";

// Remote tasks finish by one command and need no child thread, so they drive the parent's wakes
// directly; a local child's result reaches the same delivery planner.

const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };
const adapter = {
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for delegated task records"),
} as ProviderAdapter.ProviderAdapter["Service"];

class Offers extends Context.Service<
  Offers,
  Ref.Ref<ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>>
>()("t3/orchestration-v2/ForkWakeGroups.test/Offers") {}
const layerOffers = Layer.effect(
  Offers,
  Ref.make<ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>>([]),
);
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "fork-wake-groups" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      continuationRequests: Layer.effect(
        ProviderContinuationRequests.ProviderContinuationRequests,
        Offers.pipe(
          Effect.map((offers) => ({
            offer: (request: ProviderContinuationRequests.ProviderContinuationRequest) =>
              Ref.update(offers, (seen) => [...seen, request]),
            take: Effect.never,
          })),
        ),
      ).pipe(Layer.provide(layerOffers)),
    },
  ),
).pipe(Layer.provideMerge(layerOffers));

const seedLiveParent = (name: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make(`thread:${name}`);
    const runId = RunId.make(`run:${name}`);
    const rootNodeId = NodeId.make(`node:${name}:root`);
    const providerThreadId = ProviderThreadId.make(`provider-thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`command:create:${name}`),
      threadId,
      projectId: ProjectId.make("project:fork-wake-groups"),
      title: "Parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    yield* sink.write({
      commandId: CommandId.make(`command:seed:${name}`),
      events: [
        {
          id: EventId.make(`event:seed-provider-thread:${name}`),
          type: "provider-thread.updated",
          threadId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: instanceId,
            providerSessionId: null,
            appThreadId: threadId,
            ownerNodeId: rootNodeId,
            nativeThreadRef: { driver, nativeId: `native:${name}`, strength: "strong" },
            nativeConversationHeadRef: null,
            status: "active",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          id: EventId.make(`event:seed-node:${name}`),
          type: "node.updated",
          threadId,
          runId,
          nodeId: rootNodeId,
          driver,
          providerInstanceId: instanceId,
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
        },
        {
          id: EventId.make(`event:seed-run:${name}`),
          type: "run.updated",
          threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: runId,
            threadId,
            ordinal: 1,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId,
            userMessageId: MessageId.make(`message:seed-user:${name}`),
            rootNodeId,
            activeAttemptId: null,
            status: "running",
            requestedAt: now,
            startedAt: now,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ],
    });
    return { threadId, runId, rootNodeId };
  });

type Parent = Effect.Success<ReturnType<typeof seedLiveParent>>;

const start = (parent: Parent, name: string, wakeGroup: string | undefined) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const recorded = yield* orchestrator.dispatch({
      type: "delegated_task.remote.request",
      commandId: CommandId.make(`command:remote-delegate:${parent.threadId}:${name}`),
      parentThreadId: parent.threadId,
      parentRunId: parent.runId,
      parentNodeId: parent.rootNodeId,
      task: `Do ${name} there.`,
      driver: ProviderDriverKind.make("remote"),
      modelSelection,
      remoteChild: {
        environmentId: EnvironmentId.make("environment:box"),
        threadId: ThreadId.make(`thread:on-the-box:${parent.threadId}:${name}`),
        label: "Box",
      },
      completionWake: "always",
      ...(wakeGroup === undefined ? {} : { wakeGroup }),
    });
    const event = recorded.storedEvents.find((stored) => stored.event.type === "subagent.updated");
    assert.isDefined(event);
    return NodeId.make(event!.event.type === "subagent.updated" ? event!.event.payload.id : "");
  });

const finish = (parent: Parent, taskId: NodeId, status: "completed" | "failed" = "completed") =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "delegated_task.remote.complete",
      commandId: CommandId.make(`command:remote-complete:${taskId}`),
      parentThreadId: parent.threadId,
      taskId,
      status,
      result: `${taskId} ${status}.`,
      stoppedThere: "ran-out",
    });
  });

const wakeOf = (parent: Parent) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projection = yield* orchestrator.getThreadProjection(parent.threadId);
    const run = projection.runs.find((candidate) => candidate.id === parent.runId);
    const states = new Map(
      projection.subagents.map((task) => [task.id, task.completionDelivery?.state]),
    );
    return { taskIds: run?.delegatedCompletion?.delivery?.taskIds ?? [], states };
  });

const offerCount = Effect.gen(function* () {
  return (yield* Ref.get(yield* Offers)).length;
});

it.layer(layerTest)("wake groups", (it) => {
  it.effect("a group's finished subs wait for the last, then wake the parent once", () =>
    Effect.gen(function* () {
      const parent = yield* seedLiveParent("together");
      const offersBefore = yield* offerCount;
      const first = yield* start(parent, "first", "default");
      const second = yield* start(parent, "second", "default");

      yield* finish(parent, first);
      const held = yield* wakeOf(parent);
      assert.deepEqual(held.taskIds, []);
      assert.equal(held.states.get(first), "pending");
      assert.equal(yield* offerCount, offersBefore);

      yield* finish(parent, second);
      const woke = yield* wakeOf(parent);
      assert.deepEqual([...woke.taskIds].sort(), [first, second].sort());
      assert.equal(woke.states.get(first), "claimed");
      assert.equal(woke.states.get(second), "claimed");
      assert.equal(yield* offerCount, offersBefore + 1);
    }),
  );

  it.effect("a failed sub wakes the parent at once, with its group's finished subs", () =>
    Effect.gen(function* () {
      const parent = yield* seedLiveParent("failure");
      const offersBefore = yield* offerCount;
      const done = yield* start(parent, "done", "default");
      const broken = yield* start(parent, "broken", "default");
      const slow = yield* start(parent, "slow", "default");

      yield* finish(parent, done);
      assert.equal(yield* offerCount, offersBefore);

      yield* finish(parent, broken, "failed");
      const woke = yield* wakeOf(parent);
      assert.deepEqual([...woke.taskIds].sort(), [broken, done].sort());
      assert.equal(woke.states.get(slow), undefined);
      assert.equal(yield* offerCount, offersBefore + 1);
    }),
  );

  it.effect("another group's sub wakes the parent without waiting for this one", () =>
    Effect.gen(function* () {
      const parent = yield* seedLiveParent("apart");
      const one = yield* start(parent, "one", "review");
      const two = yield* start(parent, "two", "review");
      const three = yield* start(parent, "three", "slow");

      yield* finish(parent, one);
      assert.deepEqual((yield* wakeOf(parent)).taskIds, []);

      yield* finish(parent, three);
      const first = yield* wakeOf(parent);
      assert.deepEqual(first.taskIds, [three]);
      assert.equal(first.states.get(one), "pending");

      // The wake for `three` has not started, so the review pair joins it.
      yield* finish(parent, two);
      assert.deepEqual([...(yield* wakeOf(parent)).taskIds].sort(), [one, two, three].sort());
    }),
  );

  it.effect("subs without a wake group still wake the parent one by one", () =>
    Effect.gen(function* () {
      const parent = yield* seedLiveParent("ungrouped");
      const one = yield* start(parent, "one", undefined);
      yield* start(parent, "two", undefined);
      yield* finish(parent, one);
      assert.deepEqual((yield* wakeOf(parent)).taskIds, [one]);
    }),
  );
});
