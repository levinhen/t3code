import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { CommandId, EventId, MessageId, ProjectId, ProviderThreadId, ProviderTurnId, TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { TaskGroupError } from "@t3tools/contracts/orchestrationTaskGroup";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { RoomMessageId, roomRunOwner } from "@t3tools/contracts/room";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { ClaudeProviderCapabilities } from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as TaskGroupService from "../orchestration-v2/TaskGroupService.ts";
import * as TaskGroupStore from "../orchestration-v2/TaskGroupStore.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerConfig from "../config.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as RoomDeliveryWorker from "./RoomDeliveryWorker.ts";
import * as RoomService from "./RoomService.ts";
import * as RoomStore from "./RoomStore.ts";
import * as RoomThreads from "./RoomThreads.ts";

const driver = ProviderDriverKind.make("claudeAgent");
const instanceId = ProviderInstanceId.make("claudeAgent");
const modelSelection = { instanceId, model: "claude-opus-5-5" };
const room = TaskGroupId.make("room:integration");

it.effect("delivers room messages through the orchestrator only to idle members", () =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace("room-delivery");
    const turns = new Map<
      ThreadId,
      {
        readonly turn: ProviderAdapter.ProviderAdapterTurnInput;
        readonly events: Queue.Queue<ProviderAdapter.ProviderAdapterEvent>;
      }
    >();
    const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
      instanceId,
      driver,
      getCapabilities: () => Effect.succeed(ClaudeProviderCapabilities),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: (input) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
          return {
            instanceId,
            driver,
            providerSessionId: input.providerSessionId,
            providerSession: {
              id: input.providerSessionId,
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
                providerSessionId: input.providerSessionId,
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
                turns.set(turn.providerThread.appThreadId!, { turn, events });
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
            steerTurn: () => Effect.die("rooms never steer"),
            interruptTurn: () => Effect.void,
            respondToRuntimeRequest: () => Effect.die("unused"),
            readThreadSnapshot: () => Effect.die("unused"),
            rollbackThread: () => Effect.die("unused"),
            forkThread: () => Effect.die("unused"),
          };
        }),
    };
    const database = SqlitePersistence.layerMemory;
    const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
      { name: "room-delivery" },
      ProviderAdapterRegistry.layerSingle(adapter),
      { runEffectWorker: false, databaseLayer: database },
    );
    const layerThreads = ThreadManagementService.layer.pipe(
      Layer.provide(layerOrchestrator),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(database))),
    );
    const layerRooms = RoomDeliveryWorker.layer.pipe(
      Layer.provideMerge(RoomService.layer),
      Layer.provideMerge(RoomStore.layer),
      Layer.provide(RoomThreads.layer),
      // Republishing the group's shell only matters to sidebars.
      Layer.provide(
        Layer.mock(TaskGroupService.TaskGroupService)({
          republish: ({ taskGroupId }) =>
            Effect.fail(new TaskGroupError({ taskGroupId, reason: "unavailable" })),
        }),
      ),
      Layer.provideMerge(TaskGroupStore.layer),
      Layer.provide(ServerSettings.layerTest({ roomsEnabled: true })),
      Layer.provide(database),
    );
    const layer = layerRooms.pipe(
      Layer.provideMerge(layerThreads),
      Layer.provideMerge(layerOrchestrator),
      Layer.provide(
        Layer.mergeAll(
          ProviderAdapterRegistry.layerSingle(adapter),
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
          Layer.mock(ProjectService.ProjectService)({}),
          // Room attachments are claimed through these; these tests send none.
          ServerConfig.layerTest(cwd, { prefix: "t3-room-config-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
          Layer.mock(DocumentText.DocumentText)({}),
          ServerSettings.layerTest(),
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    );

    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const effects = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const rooms = yield* RoomService.RoomService;
      const worker = yield* RoomDeliveryWorker.RoomDeliveryWorker;
      const store = yield* RoomStore.RoomStore;
      const groups = yield* TaskGroupStore.TaskGroupStore;
      const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
        orchestrator.streamDomainEvents.pipe(
          Stream.filter(predicate),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
      const running = (threadId: ThreadId) =>
        watch(
          (event) =>
            event.threadId === threadId &&
            event.type === "provider-turn.updated" &&
            event.payload.status === "running",
        );
      const completeTurn = Effect.fn("completeTurn")(function* (threadId: ThreadId) {
        const started = turns.get(threadId)!;
        const ended = yield* watch(
          (event) =>
            event.threadId === threadId &&
            event.type === "run.updated" &&
            event.payload.id === started.turn.runId &&
            event.payload.status === "completed",
        );
        const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns.find(
          (candidate) => candidate.runAttemptId === started.turn.attemptId,
        )!;
        yield* Queue.offer(started.events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
        });
        yield* Queue.offer(started.events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
          runOrdinal: started.turn.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Fiber.join(ended);
        yield* effects.drain();
      });

      const now = DateTime.formatIso(yield* DateTime.now);
      yield* groups.apply({
        aggregateKind: "task_group",
        aggregateId: room,
        eventId: EventId.make("group"),
        occurredAt: now,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        sequence: 1,
        type: "task_group.created",
        payload: {
          id: room,
          title: "Integration room",
          hasCustomTitle: true,
          color: "blue",
          pinnedAt: null,
          pinOrderKey: null,
          archivedAt: null,
          createdAt: now,
          updatedAt: now,
        },
      } as never);
      const threads = [ThreadId.make("thread:busy"), ThreadId.make("thread:idle")] as const;
      for (const [index, threadId] of threads.entries()) {
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`create-${index}`),
          threadId,
          projectId: ProjectId.make("project:rooms"),
          title: threadId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: `${cwd}`,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "thread.taskGroup.set",
          commandId: CommandId.make(`group-${index}`),
          threadId,
          taskGroupId: room,
        });
      }
      const [busy, idle] = threads;
      yield* rooms.open({ roomId: room });
      expect((yield* store.listMembers(room)).map((member) => member.handle).toSorted()).toEqual([
        "claude",
        "claude-2",
      ]);
      const busyHandle = (yield* rooms.memberOf(busy))!.handle;
      const idleHandle = (yield* rooms.memberOf(idle))!.handle;
      // Readers, so the shared checkout does not make one wait for the other.
      for (const threadId of threads) {
        yield* orchestrator.dispatch({
          type: "thread.interaction-mode.set",
          commandId: CommandId.make(`plan-${threadId}`),
          threadId,
          interactionMode: "plan",
        });
      }

      const busyRunning = yield* running(busy);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("private"),
        threadId: busy,
        messageId: MessageId.make("message:private"),
        text: "a private question",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* effects.drain();
      yield* Fiber.join(busyRunning);

      const idleRunning = yield* running(idle);
      yield* rooms.post({
        roomId: room,
        messageId: RoomMessageId.make("ask"),
        text: `@${busyHandle} @${idleHandle} Both of you: review session.ts.`,
      });
      yield* worker.sweep;
      yield* effects.drain();
      yield* Fiber.join(idleRunning);
      yield* worker.sweep;

      const idleProjection = yield* orchestrator.getThreadProjection(idle);
      const roomMessage = idleProjection.messages.find((message) =>
        message.id.startsWith("message:room:"),
      )!;
      expect(roomMessage.createdBy).toBe("agent");
      expect(roomMessage.creationSource).toBe("server");
      expect(roomMessage.text).toContain("Both of you: review session.ts.");
      const idleRun = idleProjection.runs.find((run) => run.id === roomMessage.runId)!;
      const idleDeliveries = yield* store.listDeliveries({ threadId: idle });
      expect(idleDeliveries.map((delivery) => delivery.status)).toEqual(["consumed"]);
      expect(roomRunOwner(idleProjection.runs, idleDeliveries, idleRun.id)?.roomId).toBe(room);

      // The busy member's private turn got nothing from the room.
      const busyBefore = yield* orchestrator.getThreadProjection(busy);
      expect(busyBefore.messages.some((message) => message.id.startsWith("message:room:"))).toBe(
        false,
      );
      expect(busyBefore.runs).toHaveLength(1);

      const busyRoomRunning = yield* running(busy);
      yield* completeTurn(busy);
      yield* worker.sweep;
      yield* effects.drain();
      yield* Fiber.join(busyRoomRunning);
      yield* worker.sweep;
      expect((yield* store.listDeliveries({ threadId: busy })).map((d) => d.status)).toEqual([
        "consumed",
      ]);

      yield* completeTurn(idle);
      yield* worker.sweep;
      expect((yield* store.listDeliveries({ threadId: idle })).map((d) => d.status)).toEqual([
        "finished",
      ]);

      // A message that invites a model starts its thread in the room's checkout, then wakes it.
      const invited = ThreadId.make("thread:invited");
      const invitedRunning = yield* running(invited);
      yield* rooms.post({
        roomId: room,
        messageId: RoomMessageId.make("invite"),
        text: "@claude-3 check the tests.",
        invites: [
          { threadId: invited, modelSelection, handle: "claude-3", title: "Check the tests" },
        ],
      });
      expect((yield* rooms.memberOf(invited))?.handle).toBe("claude-3");
      expect(yield* orchestrator.getThreadShell(invited)).toMatchObject({
        taskGroupId: room,
        title: "Check the tests",
        worktreePath: cwd,
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      yield* worker.sweep;
      yield* effects.drain();
      yield* Fiber.join(invitedRunning);
      const invitedMessages = (yield* orchestrator.getThreadProjection(invited)).messages;
      expect(invitedMessages.map((message) => message.text)).toEqual([
        expect.stringContaining("check the tests."),
      ]);
    }).pipe(Effect.provide(layer));
  }),
);
