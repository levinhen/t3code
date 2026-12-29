import { assert, it, vi } from "@effect/vitest";
import { CommandId, EventId, MessageId, ProjectId, TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ServerSettings from "../serverSettings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as TaskGroupFolders from "./TaskGroupFolders.ts";
import * as TaskGroupService from "./TaskGroupService.ts";
import * as TaskGroupStore from "./TaskGroupStore.ts";
import * as TaskGroupTitleService from "./TaskGroupTitleService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const projectId = ProjectId.make("task-group-project");
const instanceId = ProviderInstanceId.make("codex");

const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process required"),
} as ProviderAdapter.ProviderAdapter["Service"];

const removedFolders: Array<TaskGroupId> = [];

function makeHarness(
  generateThreadTitle: TextGeneration.TextGeneration["Service"]["generateThreadTitle"],
  folders: Partial<TaskGroupFolders.TaskGroupFolders["Service"]> = {},
) {
  const database = SqlitePersistence.layerMemory;
  const runtime = ProviderReplayHarness.layerWithRegistry(
    { name: "task-groups" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: database, runEffectWorker: false },
  );
  const settings = ServerSettings.layerTest({});
  const persistence = Layer.mergeAll(
    TaskGroupStore.layer,
    ProjectStore.layer,
    CommandReceiptStore.layer,
  ).pipe(Layer.provide(database));
  const threads = ThreadManagement.layer.pipe(
    Layer.provide(Layer.mergeAll(runtime, settings, persistence)),
  );
  const titles = TaskGroupTitleService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        runtime,
        settings,
        persistence,
        Layer.mock(TextGeneration.TextGeneration)({ generateThreadTitle }),
      ),
    ),
  );
  const groups = TaskGroupService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        runtime,
        persistence,
        threads,
        titles,
        Layer.mock(TaskGroupFolders.TaskGroupFolders)({
          ensure: () => Effect.void,
          remove: (taskGroupId) => Effect.sync(() => void removedFolders.push(taskGroupId)),
          ...folders,
        }),
      ),
    ),
  );
  return Layer.mergeAll(runtime, persistence, titles, groups);
}

function createThread(
  threadId: ThreadId,
  taskGroupId?: TaskGroupId,
): OrchestrationV2Command & { type: "thread.create" } {
  return {
    type: "thread.create",
    commandId: CommandId.make(`create:${threadId}`),
    threadId,
    projectId,
    ...(taskGroupId === undefined ? {} : { taskGroupId }),
    title: "Repair exports",
    runtimeMode: "full-access",
    interactionMode: "default",
    modelSelection: { instanceId, model: "gpt-5.1-codex" },
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  };
}

const seedProject = Effect.gen(function* () {
  const projects = yield* ProjectStore.ProjectStoreV2;
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* projects.apply({
    aggregateKind: "project",
    aggregateId: projectId,
    eventId: EventId.make("test-project"),
    sequence: 1,
    occurredAt: now,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.created",
    payload: {
      projectId,
      title: "Data Pipeline",
      workspaceRoot: "/repo",
      defaultModelSelection: null,
      scripts: [],
      createdAt: now,
      updatedAt: now,
    },
  });
});

it.effect(
  "Orchestrator validates membership, normalizes cross-group parents, and keeps threads on delete",
  () =>
    Effect.gen(function* () {
      const groups = yield* TaskGroupService.TaskGroupService;
      const store = yield* TaskGroupStore.TaskGroupStore;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("existing-thread");
      const parentId = ThreadId.make("sidebar-parent");
      const newId = ThreadId.make("new-thread");
      const groupId = TaskGroupId.make("group");
      const missingId = TaskGroupId.make("missing");
      const failedCreate = yield* orchestrator
        .dispatch(createThread(newId, missingId))
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(failedCreate));
      assert.isNull(yield* orchestrator.getThreadShell(newId));

      yield* orchestrator.dispatch(createThread(parentId));
      yield* orchestrator.dispatch(createThread(threadId));
      yield* orchestrator.dispatch({
        type: "thread.sidebar-parent.set",
        commandId: CommandId.make("nest"),
        threadId,
        parent: { kind: "thread", threadId: parentId },
      });
      const invalid = yield* groups
        .create({ taskGroupId: missingId, threadIds: [threadId, newId] })
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(invalid));
      assert.isTrue(Option.isNone(yield* store.getShell(missingId)));
      assert.isNull((yield* orchestrator.getThreadShell(threadId))?.taskGroupId);

      yield* groups.create({ taskGroupId: groupId, title: "Export repairs" });
      yield* orchestrator.dispatch({
        type: "thread.taskGroup.set",
        commandId: CommandId.make("move"),
        threadId,
        taskGroupId: groupId,
      });
      const shell = yield* orchestrator.getThreadShell(threadId);
      assert.deepEqual(shell?.sidebarParent, { kind: "top_level" });
      assert.equal(shell?.taskGroupId, groupId);

      yield* orchestrator.dispatch({
        ...createThread(newId, groupId),
        commandId: CommandId.make("create-in-group"),
      });
      assert.equal((yield* orchestrator.getThreadShell(newId))?.taskGroupId, groupId);
      const removedBefore = removedFolders.length;
      const archived = yield* groups.update({
        taskGroupId: groupId,
        archived: true,
        settleMemberThreads: true,
      });
      assert.isNotNull(archived.taskGroup.archivedAt);
      assert.equal((yield* orchestrator.getThreadShell(newId))?.settledOverride, "settled");
      yield* groups.update({ taskGroupId: groupId, archived: true });
      const restored = yield* groups.update({ taskGroupId: groupId, archived: false });
      assert.isNull(restored.taskGroup.archivedAt);
      // Archiving deletes the shared folder once; restoring starts the group without one.
      assert.deepEqual(removedFolders.slice(removedBefore), [groupId]);
      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("archive-thread"),
        threadId,
      });
      yield* groups.remove({ taskGroupId: groupId });
      // Deleting leaves the folder for an undo; the grace period is covered below.
      assert.deepEqual(removedFolders.slice(removedBefore), [groupId]);
      assert.isNull((yield* orchestrator.getThreadShell(threadId))?.taskGroupId);
      assert.isNull((yield* orchestrator.getThreadShell(newId))?.taskGroupId);
      assert.isFalse(
        Exit.isSuccess(
          yield* orchestrator
            .dispatch({
              type: "thread.taskGroup.set",
              commandId: CommandId.make("move-to-deleted"),
              threadId: newId,
              taskGroupId: groupId,
            })
            .pipe(Effect.exit),
        ),
      );
      assert.equal((yield* store.listShells()).length, 0);
    }).pipe(Effect.provide(makeHarness(() => Effect.die("Named groups do not need a provider")))),
);

it.effect("settles an archived group member after its current run completes", () =>
  Effect.gen(function* () {
    const events = yield* EventSink.EventSinkV2;
    const groups = yield* TaskGroupService.TaskGroupService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("running-member");
    const { taskGroup } = yield* groups.create({ title: "Background export cleanup" });
    const create = createThread(threadId, taskGroup.id);
    yield* orchestrator.dispatch(create);
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("running-member-prompt"),
      threadId,
      messageId: MessageId.make("running-member-prompt"),
      text: "Finish the export cleanup.",
      modelSelection: create.modelSelection,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "start_immediately" },
    });
    const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0];
    if (run === undefined) return yield* Effect.die("Missing run");

    const settled = yield* orchestrator
      .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "thread.settled" })
      .pipe(Stream.runHead, Effect.forkChild);
    yield* groups.update({ taskGroupId: taskGroup.id, archived: true, settleMemberThreads: true });
    assert.isNull((yield* orchestrator.getThreadShell(threadId))?.settledOverride);

    const now = yield* DateTime.now;
    yield* events.write({
      events: [
        {
          id: EventId.make("running-member-completed"),
          type: "run.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: { ...run, status: "completed", startedAt: now, completedAt: now },
        },
      ],
    });
    yield* Fiber.join(settled);
    assert.equal((yield* orchestrator.getThreadShell(threadId))?.settledOverride, "settled");
  }).pipe(Effect.provide(makeHarness(() => Effect.die("Named groups do not need a provider")))),
);

it.effect("restoring a completed group brings back only the members its completion settled", () =>
  Effect.gen(function* () {
    const groups = yield* TaskGroupService.TaskGroupService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const earlierId = ThreadId.make("settled-before-completion");
    const openId = ThreadId.make("open-at-completion");
    const { taskGroup } = yield* groups.create({ title: "Export repairs" });
    yield* orchestrator.dispatch(createThread(earlierId, taskGroup.id));
    yield* orchestrator.dispatch(createThread(openId, taskGroup.id));
    yield* orchestrator.dispatch({
      type: "thread.settle",
      commandId: CommandId.make("settle-earlier"),
      threadId: earlierId,
    });
    yield* TestClock.adjust("1 minute");

    yield* groups.update({ taskGroupId: taskGroup.id, archived: true, settleMemberThreads: true });
    assert.equal((yield* orchestrator.getThreadShell(openId))?.settledOverride, "settled");
    yield* TestClock.adjust("1 minute");

    yield* groups.update({ taskGroupId: taskGroup.id, archived: false });
    assert.equal((yield* orchestrator.getThreadShell(openId))?.settledOverride, "active");
    assert.equal((yield* orchestrator.getThreadShell(earlierId))?.settledOverride, "settled");
  }).pipe(Effect.provide(makeHarness(() => Effect.die("Named groups do not need a provider")))),
);

it.effect("undoing a delete restores the group, its ungrouped members and its folder", () =>
  Effect.gen(function* () {
    const removals = yield* Queue.unbounded<TaskGroupId>();
    yield* Effect.gen(function* () {
      const groups = yield* TaskGroupService.TaskGroupService;
      const store = yield* TaskGroupStore.TaskGroupStore;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const keptId = ThreadId.make("kept-member");
      const movedId = ThreadId.make("moved-member");
      const { taskGroup } = yield* groups.create({ title: "Export repairs", color: "purple" });
      yield* orchestrator.dispatch(createThread(keptId, taskGroup.id));
      yield* orchestrator.dispatch(createThread(movedId, taskGroup.id));
      yield* groups.update({ taskGroupId: taskGroup.id, pinned: true, pinOrderKey: "b" });
      const before = Option.getOrThrow(yield* store.getShell(taskGroup.id));

      const removed = yield* groups.remove({ taskGroupId: taskGroup.id });
      assert.sameMembers([...(removed.threadIds ?? [])], [keptId, movedId]);
      const elsewhere = yield* groups.create({ title: "Elsewhere" });
      yield* orchestrator.dispatch({
        type: "thread.taskGroup.set",
        commandId: CommandId.make("move-elsewhere"),
        threadId: movedId,
        taskGroupId: elsewhere.taskGroup.id,
      });

      const { taskGroup: restored } = yield* groups.undelete({
        taskGroupId: taskGroup.id,
        threadIds: removed.threadIds ?? [],
      });
      assert.deepEqual(Option.getOrNull(yield* store.getShell(taskGroup.id)), {
        ...before,
        updatedAt: restored.updatedAt,
      });
      assert.equal((yield* orchestrator.getThreadShell(keptId))?.taskGroupId, taskGroup.id);
      assert.equal(
        (yield* orchestrator.getThreadShell(movedId))?.taskGroupId,
        elsewhere.taskGroup.id,
      );
      yield* TestClock.adjust(TaskGroupService.DELETED_FOLDER_GRACE);
      assert.equal(yield* Queue.size(removals), 0);

      yield* groups.remove({ taskGroupId: taskGroup.id });
      yield* TestClock.adjust(TaskGroupService.DELETED_FOLDER_GRACE);
      assert.equal(yield* Queue.take(removals), taskGroup.id);
    }).pipe(
      Effect.provide(
        makeHarness(() => Effect.die("Named groups do not need a provider"), {
          remove: (taskGroupId) => Queue.offer(removals, taskGroupId).pipe(Effect.asVoid),
        }),
      ),
    );
  }),
);

it.effect("coalesces automatic titles and keeps a manual rename made while the provider runs", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const generate = vi.fn<TextGeneration.TextGeneration["Service"]["generateThreadTitle"]>(
      (input) =>
        Effect.gen(function* () {
          assert.include(input.message, "Repair exports");
          assert.include(input.message, "Data Pipeline");
          if (input.previousTitle === undefined) {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
          }
          return { title: "Export Pipeline Recovery With Verified Rollback Instructions" };
        }),
    );
    yield* Effect.gen(function* () {
      yield* seedProject;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const groups = yield* TaskGroupService.TaskGroupService;
      const titles = yield* TaskGroupTitleService.TaskGroupTitleService;
      const store = yield* TaskGroupStore.TaskGroupStore;
      const threadId = ThreadId.make("repair");
      yield* orchestrator.dispatch(createThread(threadId));
      const { taskGroup } = yield* groups.create({ threadIds: [threadId] });
      yield* Deferred.await(started);
      yield* titles.request(taskGroup.id);
      yield* titles.request(taskGroup.id);
      yield* groups.update({ taskGroupId: taskGroup.id, title: "Manual title" });
      yield* Deferred.succeed(release, undefined);
      yield* titles.drain;
      assert.equal(generate.mock.calls.length, 1);
      assert.equal(Option.getOrNull(yield* store.getShell(taskGroup.id))?.title, "Manual title");

      yield* groups.regenerateTitle({ taskGroupId: taskGroup.id });
      yield* titles.drain;
      const regenerated = Option.getOrNull(yield* store.getShell(taskGroup.id));
      assert.equal(regenerated?.title, "Export Pipeline Recovery With Verified Rollback");
      assert.isTrue(regenerated?.hasCustomTitle);
      assert.equal(generate.mock.calls[1]?.[0].previousTitle, "Manual title");
    }).pipe(Effect.provide(makeHarness(generate)));
  }),
);

it.effect("names a group once and keeps the name when more threads join", () =>
  Effect.gen(function* () {
    const titles = ["CSV Export Cleanup", "Broader Pipeline Overhaul"];
    let calls = 0;
    const generate = vi.fn<TextGeneration.TextGeneration["Service"]["generateThreadTitle"]>(() =>
      Effect.succeed({ title: titles[calls++] ?? "Unexpected Extra Name" }),
    );
    yield* Effect.gen(function* () {
      yield* seedProject;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const groups = yield* TaskGroupService.TaskGroupService;
      const titleService = yield* TaskGroupTitleService.TaskGroupTitleService;
      const store = yield* TaskGroupStore.TaskGroupStore;
      const firstId = ThreadId.make("first-member");
      yield* orchestrator.dispatch(createThread(firstId));
      const { taskGroup } = yield* groups.create({ threadIds: [firstId] });
      yield* titleService.drain;
      assert.equal(Option.getOrNull(yield* store.getShell(taskGroup.id))?.title, titles[0]);

      yield* orchestrator.dispatch(createThread(ThreadId.make("second-member"), taskGroup.id));
      yield* titleService.request(taskGroup.id);
      yield* titleService.drain;
      assert.equal(generate.mock.calls.length, 1);
      assert.equal(Option.getOrNull(yield* store.getShell(taskGroup.id))?.title, titles[0]);

      // Regenerating answers once the new name is saved.
      yield* groups.regenerateTitle({ taskGroupId: taskGroup.id });
      assert.equal(Option.getOrNull(yield* store.getShell(taskGroup.id))?.title, titles[1]);
    }).pipe(Effect.provide(makeHarness(generate)));
  }),
);

it.effect("defers opt-out groups until a member receives its first user message", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const generate = vi.fn<TextGeneration.TextGeneration["Service"]["generateThreadTitle"]>(() =>
      Effect.gen(function* () {
        yield* Deferred.succeed(started, undefined);
        return { title: "CSV Export Cleanup" };
      }),
    );
    yield* Effect.gen(function* () {
      yield* seedProject;
      const events = yield* EventSink.EventSinkV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const groups = yield* TaskGroupService.TaskGroupService;
      const titles = yield* TaskGroupTitleService.TaskGroupTitleService;
      const store = yield* TaskGroupStore.TaskGroupStore;
      const threadId = ThreadId.make("csv");
      yield* orchestrator.dispatch(createThread(threadId));
      const { taskGroup } = yield* groups.create({
        threadIds: [threadId],
        autoSummarizeTitle: false,
      });
      assert.equal(generate.mock.calls.length, 0);

      const now = yield* DateTime.now;
      yield* events.write({
        events: [
          {
            id: EventId.make("first-user-message"),
            threadId,
            type: "message.updated",
            occurredAt: now,
            payload: {
              id: MessageId.make("message-one"),
              threadId,
              nodeId: null,
              runId: null,
              role: "user",
              createdBy: "user",
              creationSource: "web",
              text: "Fix blank CSV rows",
              attachments: [],
              streaming: false,
              createdAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      assert.include(
        (yield* store.readTitleContext(taskGroup.id))[0]?.message,
        "Fix blank CSV rows",
      );
      yield* Deferred.await(started);
      yield* titles.drain;
      assert.include(generate.mock.calls[0]?.[0].message, "Fix blank CSV rows");
      assert.equal(
        Option.getOrNull(yield* store.getShell(taskGroup.id))?.title,
        "CSV Export Cleanup",
      );
    }).pipe(Effect.provide(makeHarness(generate)));
  }),
);
