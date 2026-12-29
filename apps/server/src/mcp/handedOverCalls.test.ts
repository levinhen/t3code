import { assert, it } from "@effect/vitest";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2StoredEvent } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import { liveThreadShell } from "./McpToolAccess.testkit.ts";

const threadId = ThreadId.make("thread:held-agent");

const ScheduleTool = Tool.make("schedule", {
  success: Schema.Struct({ scheduled: Schema.Boolean }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
  ],
});
const ScheduleToolkit = Toolkit.make(ScheduleTool);
const handlers = McpToolAccess.toLayer(ScheduleToolkit, {
  schedule: McpToolAccess.writes(() => Effect.succeed({ scheduled: true })),
});

const heldAgent: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:held-agent"),
  requestNamespace: "provider-session:held-agent",
  thread: {
    threadId,
    providerSessionId: "provider-session:held-agent",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  handedOver: true,
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
};

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "held-agent", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "held-agent", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const decodeOutcome = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ scheduled: Schema.Boolean }),
      Schema.Struct({ code: Schema.String }),
    ]),
  ),
);

/** A thread the next server has not continued yet: it has no active run until the test starts one. */
const makeThreads = Effect.gen(function* () {
  const shell = yield* Ref.make(liveThreadShell(threadId, { activeRunId: null }));
  const subscribed = yield* Deferred.make<void>();
  const runUpdates = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
  const layer = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: () => Ref.get(shell),
    getThreadEventSequence: () => Effect.succeed(0),
    streamStoredEventsFrom: (input) =>
      input?.eventType === "run.updated"
        ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
            Stream.drain,
            Stream.concat(Stream.fromQueue(runUpdates)),
          )
        : Stream.never,
  });
  const startRun = Effect.gen(function* () {
    const runId = RunId.make("run:continued");
    yield* Ref.update(shell, (current) => ({ ...current, activeRunId: runId }));
    yield* Queue.offer(runUpdates, {
      sequence: 1,
      event: { type: "run.updated", threadId, payload: { id: runId, status: "starting" } },
    } as unknown as OrchestrationV2StoredEvent);
  });
  return { layer, subscribed, startRun };
});

const callSchedule = (
  scope: McpInvocationContext.McpInvocationScope,
  threads: Layer.Layer<ThreadManagement.ThreadManagementService>,
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name: "schedule", arguments: {} })),
    Effect.flatMap(({ content }) =>
      decodeOutcome(content.map((part) => (part.type === "text" ? part.text : "")).join("")),
    ),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, mcpClient),
    Effect.provide(
      Layer.mergeAll(
        McpHttpServer.toolkitRegistration(ScheduleToolkit, handlers),
        McpHttpServer.layerHandedOverCalls,
      ).pipe(Layer.provideMerge(McpHttpServer.layerInProcessMcpServer), Layer.provide(threads)),
    ),
  );

/** The call's outcome, or `"waiting"` once it waits for a run. */
const untilWaiting = <A, E>(call: Fiber.Fiber<A, E>, subscribed: Deferred.Deferred<void>) =>
  Effect.raceFirst(
    Deferred.await(subscribed).pipe(Effect.as("waiting" as const)),
    Fiber.join(call),
  );

it.effect("a held agent's call waits for the next server to continue its run", () =>
  Effect.gen(function* () {
    const threads = yield* makeThreads;
    const call = yield* callSchedule(heldAgent, threads.layer).pipe(Effect.forkChild);
    assert.equal(yield* untilWaiting(call, threads.subscribed), "waiting");
    yield* threads.startRun;

    assert.deepEqual(yield* Fiber.join(call), { scheduled: true });
  }),
);

it.effect("only a held agent waits, and not past the run that never comes back", () =>
  Effect.gen(function* () {
    const { handedOver: _handedOver, ...ordinaryAgent } = heldAgent;
    const ordinary = yield* makeThreads;
    const ordinaryCall = yield* callSchedule(ordinaryAgent, ordinary.layer).pipe(Effect.forkChild);
    assert.deepEqual(yield* untilWaiting(ordinaryCall, ordinary.subscribed), {
      code: "parent_not_active",
    });

    const threads = yield* makeThreads;
    const call = yield* callSchedule(heldAgent, threads.layer).pipe(Effect.forkChild);
    assert.equal(yield* untilWaiting(call, threads.subscribed), "waiting");
    yield* TestClock.adjust("10 seconds");

    assert.deepEqual(yield* Fiber.join(call), { code: "parent_not_active" });
  }),
);
