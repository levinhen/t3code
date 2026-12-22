import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ComposerContextId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ThreadChannelContext from "./ThreadChannelContext.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerWith = (
  settings: NonNullable<
    Parameters<typeof ProviderReplayHarness.layerWithRegistry>[2]
  >["settings"] = {},
) =>
  Layer.mergeAll(
    layerDatabase,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
    EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "user-directed-subthreads" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      { databaseLayer: layerDatabase, runEffectWorker: false, settings },
    ),
  );
const layerTest = layerWith();

const answer = Effect.fn("answer")(function* (run: OrchestrationV2Run, text: string) {
  const eventSink = yield* EventSink.EventSinkV2;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const now = yield* DateTime.now;
  yield* eventSink.write({
    events: [
      {
        id: EventId.make(`event:answer:${run.id}`),
        type: "message.updated",
        threadId: run.threadId,
        runId: run.id,
        occurredAt: now,
        payload: {
          id: MessageId.make(`message:answer:${run.id}`),
          threadId: run.threadId,
          runId: run.id,
          nodeId: null,
          role: "assistant",
          text,
          attachments: [],
          streaming: false,
          createdBy: "agent",
          creationSource: "server",
          createdAt: now,
          updatedAt: now,
        },
      },
      {
        id: EventId.make(`event:answer-run:${run.id}`),
        type: "run.updated",
        threadId: run.threadId,
        runId: run.id,
        occurredAt: now,
        payload: { ...run, status: "completed", startedAt: now, completedAt: now },
      },
    ],
  });
  yield* orchestrator.recoverDelegatedTasks;
});

it.effect("a leading chip naming a member continues its conversation under a new card", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parentThreadId = ThreadId.make("thread:channel-parent");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-channel-parent"),
      threadId: parentThreadId,
      projectId: ProjectId.make("project:channel"),
      title: "Parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("first-ask"),
      threadId: parentThreadId,
      messageId: MessageId.make("first-ask-message"),
      text: "model:codex/gpt-5.1-codex Review this",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const first = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
    const childThreadId = first.childThreadId!;
    const firstRun = (yield* orchestrator.getThreadProjection(childThreadId)).runs[0]!;
    yield* answer(firstRun, "First");

    const followUp = {
      type: "message.dispatch",
      commandId: CommandId.make("continue-ask"),
      threadId: parentThreadId,
      messageId: MessageId.make("continue-ask-message"),
      text: "[Review this](t3-context://v1/thread/thread_member) Now?",
      context: {
        version: 1,
        records: [
          {
            version: 1,
            kind: "thread",
            contextId: ComposerContextId.make("thread_member"),
            label: "Review this",
            environmentId: EnvironmentId.make("environment:local"),
            threadId: childThreadId,
            title: "Review this",
          },
        ],
      },
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    } as const;
    yield* orchestrator.dispatch(followUp);
    yield* orchestrator.dispatch(followUp);

    let parent = yield* orchestrator.getThreadProjection(parentThreadId);
    assert.lengthOf(parent.runs, 0);
    assert.lengthOf(parent.subagents, 2);
    assert.deepEqual(
      parent.turnItems.slice(-2).map((item) => item.type),
      ["user_message", "subagent"],
    );
    const second = parent.subagents.find((task) => task.id !== first.id)!;
    assert.equal(second.childThreadId, childThreadId);
    assert.equal(second.createdBy, "user");
    assert.isNull(second.runId);
    assert.equal(second.completionDelivery?.state, "disposed");

    const child = yield* orchestrator.getThreadProjection(childThreadId);
    const userMessages = child.messages.filter((message) => message.role === "user");
    assert.deepEqual(
      userMessages.map((message) => message.text),
      ["Review this", "Now?"],
    );
    const secondRun = child.runs.find((run) => run.userMessageId === userMessages[1]!.id)!;
    assert.equal(secondRun.delegatedTaskId, second.id);

    yield* answer(secondRun, "Second");
    parent = yield* orchestrator.getThreadProjection(parentThreadId);
    assert.equal(parent.subagents.find((task) => task.id === first.id)?.result, "First");
    assert.equal(parent.subagents.find((task) => task.id === second.id)?.result, "Second");
    assert.lengthOf(parent.runs, 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a model chip starts its child at the effort the user fixed for that model", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parentThreadId = ThreadId.make("thread:channel-effort");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-channel-effort"),
      threadId: parentThreadId,
      projectId: ProjectId.make("project:channel"),
      title: "Parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("effort-ask"),
      threadId: parentThreadId,
      messageId: MessageId.make("effort-ask-message"),
      text: "model:codex/gpt-5.1-codex Review this",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parent = yield* orchestrator.getThreadProjection(parentThreadId);
    const child = yield* orchestrator.getThreadProjection(parent.subagents[0]!.childThreadId!);
    assert.deepEqual(child.thread.modelSelection, {
      ...modelSelection,
      options: [{ id: "reasoningEffort", value: "xhigh" }],
    });
    assert.deepEqual(parent.thread.modelSelection, modelSelection);
  }).pipe(
    Effect.provide(
      layerWith({
        modelEffortDefaults: {
          [instanceId]: { "gpt-5.1-codex": { id: "reasoningEffort", value: "xhigh" } },
        },
      }),
    ),
  ),
);

it.effect("a leading chip naming a thread that is not a member stays a reference", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parentThreadId = ThreadId.make("thread:channel-reference");
    const otherThreadId = ThreadId.make("thread:channel-other");
    for (const threadId of [parentThreadId, otherThreadId]) {
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`create-${threadId}`),
        threadId,
        projectId: ProjectId.make("project:channel"),
        title: "Thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
    }
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("reference-ask"),
      threadId: parentThreadId,
      messageId: MessageId.make("reference-ask-message"),
      text: "[Thread](t3-context://v1/thread/thread_other) Summarize it",
      context: {
        version: 1,
        records: [
          {
            version: 1,
            kind: "thread",
            contextId: ComposerContextId.make("thread_other"),
            label: "Thread",
            environmentId: EnvironmentId.make("environment:local"),
            threadId: otherThreadId,
            title: "Thread",
          },
        ],
      },
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parent = yield* orchestrator.getThreadProjection(parentThreadId);
    assert.lengthOf(parent.subagents, 0);
    assert.lengthOf(parent.runs, 1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a reply quote before a leading model chip stays out of the new child's title", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parentThreadId = ThreadId.make("thread:channel-reply-title");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-reply-title"),
      threadId: parentThreadId,
      projectId: ProjectId.make("project:channel"),
      title: "Thread",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("reply-title-ask"),
      threadId: parentThreadId,
      messageId: MessageId.make("reply-title-ask-message"),
      text: "[The project has one module](t3-context://v1/response/response_1) model:codex/gpt-5.1-codex Write tests",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parent = yield* orchestrator.getThreadProjection(parentThreadId);
    assert.lengthOf(parent.runs, 0);
    assert.strictEqual(parent.subagents[0]?.title, "Write tests");
  }).pipe(Effect.provide(layerTest)),
);

const layerChannel = ThreadChannelContext.layer.pipe(
  Layer.provide(
    Layer.succeed(McpAppModelContext.McpAppModelContext, {
      set: () => Effect.void,
      forThread: () => Effect.succeed([]),
    }),
  ),
  Layer.provideMerge(layerTest),
);

const channelNote = Effect.fn("channelNote")(function* (threadId: ThreadId) {
  const context = yield* McpAppModelContext.McpAppModelContext;
  const entries = yield* context.forThread(threadId);
  return entries.find((entry) => entry.itemId === ThreadChannelContext.THREAD_CHANNEL_CONTEXT_KEY)
    ?.text;
});

it.effect("each addressed participant gets what it missed in the thread's conversation", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parentThreadId = ThreadId.make("thread:channel-context");
    const send = (id: string, text: string, context?: unknown) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(id),
        threadId: parentThreadId,
        messageId: MessageId.make(`${id}-message`),
        text,
        ...(context === undefined ? {} : { context: context as never }),
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
    const latestRun = (threadId: ThreadId) =>
      orchestrator
        .getThreadProjection(threadId)
        .pipe(
          Effect.map((projection) => projection.runs.toSorted((a, b) => b.ordinal - a.ordinal)[0]!),
        );
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-channel-context"),
      threadId: parentThreadId,
      projectId: ProjectId.make("project:channel"),
      title: "Parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* send("propose", "Propose a plan");
    yield* TestClock.adjust("1 second");
    yield* answer(yield* latestRun(parentThreadId), "Plan A");
    yield* TestClock.adjust("1 second");

    yield* send("review", "model:codex/gpt-5.1-codex Review this");
    const childThreadId = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!
      .childThreadId!;
    const joined = yield* channelNote(childThreadId);
    assert.include(joined, "[User] Propose a plan");
    assert.include(joined, "Plan A");
    assert.notInclude(joined, "Review this");
    yield* TestClock.adjust("1 second");
    yield* answer(yield* latestRun(childThreadId), "Plan A is risky");
    yield* TestClock.adjust("1 second");

    yield* send("switch", "Switch to plan B");
    const hostNote = yield* channelNote(parentThreadId);
    assert.include(hostNote, "[User] @gpt-5.1-codex Review this");
    assert.include(hostNote, "[gpt-5.1-codex] Plan A is risky");
    yield* TestClock.adjust("1 second");
    yield* answer(yield* latestRun(parentThreadId), "Plan B");
    yield* TestClock.adjust("1 second");

    yield* send("again", "[Review](t3-context://v1/thread/thread_member) Now?", {
      version: 1,
      records: [
        {
          version: 1,
          kind: "thread",
          contextId: "thread_member",
          label: "Review",
          environmentId: "environment:local",
          threadId: childThreadId,
          title: "Review",
        },
      ],
    });
    const again = yield* channelNote(childThreadId);
    assert.include(again, "[User] Switch to plan B");
    assert.include(again, "Plan B");
    assert.notInclude(again, "Plan A");
    assert.notInclude(again, "Now?");
  }).pipe(Effect.provide(layerChannel)),
);
