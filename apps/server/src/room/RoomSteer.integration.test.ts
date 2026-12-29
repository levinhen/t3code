import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { CommandId, EventId, MessageId, ProjectId, ProviderThreadId, ProviderTurnId, TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { TaskGroupError } from "@t3tools/contracts/orchestrationTaskGroup";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { RoomMessageId } from "@t3tools/contracts/room";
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
const room = TaskGroupId.make("room:steer-integration");

/** What the provider does with the next steer it gets. */
type SteerMode = "accept" | "decline" | "pending";

it.effect(
  "a room steer joins the running room turn, and an unread one starts no turn of its own",
  () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("room-steer");
      let steerMode: SteerMode = "accept";
      const steered: Array<MessageId> = [];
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
              steerTurn: (input) =>
                Effect.gen(function* () {
                  if (steerMode === "decline") {
                    return yield* new ProviderAdapter.ProviderAdapterSteerDeclinedError({
                      driver,
                      providerThreadId: input.providerThread.id,
                      providerTurnId: input.providerTurnId,
                    });
                  }
                  steered.push(input.message.messageId);
                  if (steerMode === "pending") {
                    // Like Claude: queued, and read only if the turn gets to it.
                    yield* Queue.offer(events, {
                      type: "steer.updated",
                      driver,
                      threadId: input.threadId,
                      runId: input.runId,
                      messageId: input.message.messageId,
                      status: "pending",
                    });
                  }
                }),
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
        { name: "room-steer" },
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
            title: "Steer room",
            hasCustomTitle: true,
            color: "blue",
            pinnedAt: null,
            pinOrderKey: null,
            archivedAt: null,
            createdAt: now,
            updatedAt: now,
          },
        } as never);
        const claude = ThreadId.make("thread:claude");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create-claude"),
          threadId: claude,
          projectId: ProjectId.make("project:rooms"),
          title: "claude",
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
          commandId: CommandId.make("group-claude"),
          threadId: claude,
          taskGroupId: room,
        });
        yield* rooms.open({ roomId: room });

        let asked = 0;
        const ask = (text: string) =>
          rooms.post({
            roomId: room,
            messageId: RoomMessageId.make(`ask-${++asked}`),
            text: `@claude ${text}`,
          });
        const projection = () => orchestrator.getThreadProjection(claude);
        const statuses = () =>
          store
            .listDeliveries({ threadId: claude })
            .pipe(Effect.map((list) => list.map((d) => `${d.mode}:${d.status}`)));
        /** The user's message starts a room turn on the idle member. */
        const startRoomTurn = Effect.fn("startRoomTurn")(function* (text: string) {
          const started = yield* running(claude);
          yield* ask(text);
          yield* worker.sweep;
          yield* effects.drain();
          yield* Fiber.join(started);
          yield* worker.sweep;
        });
        const steerItem = (messageId: MessageId) =>
          projection().pipe(
            Effect.map((current) =>
              current.turnItems.find(
                (item) => item.type === "user_message" && item.messageId === messageId,
              ),
            ),
          );
        const lastDeliveryMessage = () =>
          store
            .listDeliveries({ threadId: claude })
            .pipe(Effect.map((list) => list.at(-1)!.messageId));

        // Accepted: the message joins the running turn; it counts once that turn ends.
        yield* startRoomTurn("Split session.ts.");
        const firstRun = (yield* projection()).runs.at(-1)!;
        yield* ask("Also keep the old export.");
        yield* worker.sweep;
        yield* effects.drain();
        const acceptedId = yield* lastDeliveryMessage();
        expect(steered).toContain(acceptedId);
        const accepted = (yield* projection()).messages.find((m) => m.id === acceptedId)!;
        expect(accepted.runId).toBe(firstRun.id);
        expect(accepted.steerOnly).toBe(true);
        expect((yield* projection()).runs).toHaveLength(1);
        expect(yield* statuses()).toEqual(["start:consumed", "steer:sent"]);
        yield* completeTurn(claude);
        yield* worker.sweep;
        expect(yield* statuses()).toEqual(["start:finished", "steer:finished"]);
        expect((yield* rooms.memberOf(claude))!.deliveredSeq).toBe(
          (yield* store.getState(room))!.lastSeq,
        );

        // Declined by the provider: the steer is cancelled, and no turn starts for it.
        yield* startRoomTurn("Now the tests.");
        steerMode = "decline";
        yield* ask("Use vitest, not jest.");
        yield* worker.sweep;
        yield* effects.drain();
        const declinedId = yield* lastDeliveryMessage();
        expect((yield* steerItem(declinedId))?.status).toBe("cancelled");
        expect((yield* projection()).runs).toHaveLength(2);
        steerMode = "accept";
        const redelivered = yield* running(claude);
        yield* completeTurn(claude);
        yield* worker.sweep;
        yield* worker.sweep;
        yield* effects.drain();
        yield* Fiber.join(redelivered);
        yield* worker.sweep;
        expect(yield* statuses()).toEqual([
          "start:finished",
          "steer:finished",
          "start:finished",
          "steer:cancelled",
          "start:consumed",
        ]);
        const third = (yield* projection()).runs.at(-1)!;
        expect(third.userMessageId).not.toBe(declinedId);
        const thirdMessage = (yield* projection()).messages.find(
          (m) => m.id === third.userMessageId,
        )!;
        expect(thirdMessage.text).toContain("Use vitest, not jest.");

        // Unread when the turn ends: cancelled instead of requeued; the room delivers it next.
        steerMode = "pending";
        yield* ask("And add a changelog line.");
        const pending = yield* watch(
          (event) =>
            event.threadId === claude &&
            event.type === "turn-item.updated" &&
            event.payload.type === "user_message" &&
            event.payload.status === "pending",
        );
        yield* worker.sweep;
        yield* effects.drain();
        yield* Fiber.join(pending);
        const unreadId = yield* lastDeliveryMessage();
        const cancelled = yield* watch(
          (event) =>
            event.threadId === claude &&
            event.type === "turn-item.updated" &&
            event.payload.type === "user_message" &&
            event.payload.messageId === unreadId &&
            event.payload.status === "cancelled",
        );
        steerMode = "accept";
        const fourthRunning = yield* running(claude);
        yield* completeTurn(claude);
        yield* Fiber.join(cancelled);
        yield* worker.sweep;
        yield* worker.sweep;
        yield* effects.drain();
        yield* Fiber.join(fourthRunning);
        yield* worker.sweep;
        const runs = (yield* projection()).runs;
        expect(runs).toHaveLength(4);
        // No run ever started from a steer's own message.
        expect(runs.map((run) => run.userMessageId)).not.toContain(unreadId);
        expect(runs.map((run) => run.userMessageId)).not.toContain(declinedId);
        const fourth = (yield* projection()).messages.find(
          (m) => m.id === runs.at(-1)!.userMessageId,
        )!;
        expect(fourth.text).toContain("And add a changelog line.");
        expect((yield* statuses()).slice(-2)).toEqual(["steer:cancelled", "start:consumed"]);

        // A steer-only message never falls back to a new turn when its target is gone.
        yield* completeTurn(claude);
        const refused = yield* orchestrator
          .dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("late-steer"),
            threadId: claude,
            messageId: MessageId.make("message:late-steer"),
            text: "too late",
            attachments: [],
            dispatchMode: { type: "steer_active", targetRunId: runs.at(-1)!.id },
            steerOnly: true,
            createdBy: "agent",
            creationSource: "server",
          })
          .pipe(Effect.flip);
        expect(refused).toMatchObject({
          _tag: "OrchestratorDispatchError",
          cause: expect.stringContaining("no running turn"),
        });
        expect((yield* projection()).runs).toHaveLength(4);
      }).pipe(Effect.provide(layer));
    }),
);
