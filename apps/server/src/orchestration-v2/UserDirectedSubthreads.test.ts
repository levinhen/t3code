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
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ThreadChannelContext from "./ThreadChannelContext.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const seededAt = DateTime.makeUnsafe("2026-12-22T00:00:00.000Z");
const providerSession = (id: ProviderSessionId) => ({
  id,
  driver: ProviderDriverKind.make("codex"),
  providerInstanceId: instanceId,
  status: "ready" as const,
  cwd: "/repo",
  model: modelSelection.model,
  capabilities: CodexProviderCapabilities,
  createdAt: seededAt,
  updatedAt: seededAt,
  lastError: null,
});
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: (input) =>
    Effect.succeed({
      instanceId,
      driver: ProviderDriverKind.make("codex"),
      providerSessionId: input.providerSessionId,
      providerSession: providerSession(input.providerSessionId),
      events: Stream.never,
    } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime),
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
      text: "model:codex/gpt-other Review this",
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
      text: "model:codex/gpt-other Review this",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parent = yield* orchestrator.getThreadProjection(parentThreadId);
    const child = yield* orchestrator.getThreadProjection(parent.subagents[0]!.childThreadId!);
    assert.deepEqual(child.thread.modelSelection, {
      instanceId,
      model: "gpt-other",
      options: [{ id: "reasoningEffort", value: "xhigh" }],
    });
    assert.deepEqual(parent.thread.modelSelection, modelSelection);
  }).pipe(
    Effect.provide(
      layerWith({
        modelEffortDefaults: {
          [instanceId]: { "gpt-other": { id: "reasoningEffort", value: "xhigh" } },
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
      text: "[The project has one module](t3-context://v1/response/response_1) model:codex/gpt-other Write tests",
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

    yield* send("review", "model:codex/gpt-other Review this");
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
    assert.include(hostNote, "[User] @gpt-other Review this");
    assert.include(hostNote, "[gpt-other] Plan A is risky");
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

const openThread = Effect.fn("openThread")(function* (id: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadId = ThreadId.make(id);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create-${id}`),
    threadId,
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
  const send = Effect.fn("send")(function* (text: string) {
    yield* TestClock.adjust("1 second");
    const sequence = (yield* orchestrator.getThreadProjection(threadId)).messages.length;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`${id}-send-${sequence}`),
      threadId,
      messageId: MessageId.make(`${id}-message-${sequence}`),
      text,
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* TestClock.adjust("1 second");
  });
  const read = orchestrator.getThreadProjection(threadId);
  const members = read.pipe(
    Effect.map((parent) =>
      parent.turnItems.flatMap((item) => (item.type === "subagent" ? [item.childThreadId!] : [])),
    ),
  );
  const answerLatest = Effect.fn("answerLatest")(function* (of: ThreadId, text: string) {
    const { runs } = yield* orchestrator.getThreadProjection(of);
    yield* answer(runs.toSorted((a, b) => b.ordinal - a.ordinal)[0]!, text);
  });
  return { threadId, send, read, members, answerLatest };
});

it.effect(
  "a model named again continues its latest thread, and a new one is asked for by name",
  () =>
    Effect.gen(function* () {
      const thread = yield* openThread("thread:continue-model");
      yield* thread.send("model:codex/gpt-other Review this");
      const [first] = yield* thread.members;
      yield* thread.answerLatest(first!, "First");

      yield* thread.send("model:codex/gpt-other And now?");
      assert.deepEqual(yield* thread.members, [first, first]);
      yield* thread.answerLatest(first!, "Second");

      yield* thread.send("new-model:codex/gpt-other Look with fresh eyes");
      const [, , fresh] = yield* thread.members;
      assert.notEqual(fresh, first);
      yield* thread.answerLatest(fresh!, "Third");

      yield* thread.send("model:codex/gpt-other Thanks");
      assert.deepEqual(yield* thread.members, [first, first, fresh, fresh]);
      assert.lengthOf((yield* thread.read).runs, 0);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a message naming only the thread's own model is an ordinary message", () =>
  Effect.gen(function* () {
    const thread = yield* openThread("thread:own-model");
    yield* thread.send("model:codex/gpt-5.1-codex Go on");
    const parent = yield* thread.read;
    assert.lengthOf(parent.runs, 1);
    assert.lengthOf(parent.subagents, 0);
    assert.deepEqual(
      parent.messages.map((message) => message.text),
      ["Go on"],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("the thread's own model answers beside the others it is named with", () =>
  Effect.gen(function* () {
    const thread = yield* openThread("thread:own-and-other");
    yield* thread.send("model:codex/gpt-other、model:codex/gpt-5.1-codex Compare both");
    const parent = yield* thread.read;
    assert.lengthOf(parent.runs, 1);
    assert.lengthOf(
      parent.messages.filter((message) => message.role === "user"),
      1,
    );
    assert.deepEqual(
      parent.turnItems.map((item) => [item.type, item.runId === null]),
      [
        ["user_message", false],
        ["subagent", true],
      ],
    );
    assert.include(
      yield* channelNote(thread.threadId),
      "also went to @gpt-other, who answer it in this thread themselves",
    );
    const [child] = yield* thread.members;
    assert.isUndefined(yield* channelNote(child!));
  }).pipe(Effect.provide(layerChannel)),
);

/** Puts a dispatched run on a live provider turn, as the effect worker would. */
const startTurn = Effect.fn("startTurn")(function* (run: OrchestrationV2Run) {
  const eventSink = yield* EventSink.EventSinkV2;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const { threadId } = run;
  const providerSessionId = ProviderSessionId.make(`session:${threadId}`);
  const providerThreadId =
    run.providerThreadId ?? ProviderThreadId.make(`provider-thread:${threadId}`);
  yield* providerSessions.open({
    threadId,
    providerSessionId,
    modelSelection: run.modelSelection,
    runtimePolicy: { cwd: process.cwd(), runtimeMode: "full-access", interactionMode: "default" },
  });
  const event = { threadId, occurredAt: seededAt };
  yield* eventSink.write({
    events: [
      {
        ...event,
        id: EventId.make(`event:session:${threadId}`),
        type: "provider-session.attached",
        payload: providerSession(providerSessionId),
      },
      {
        ...event,
        id: EventId.make(`event:provider-thread:${threadId}`),
        type: "provider-thread.updated",
        payload: {
          id: providerThreadId,
          driver: adapter.driver,
          providerInstanceId: instanceId,
          providerSessionId,
          appThreadId: threadId,
          ownerNodeId: null,
          nativeThreadRef: { driver: adapter.driver, nativeId: "native", strength: "strong" },
          nativeConversationHeadRef: null,
          status: "active",
          firstRunOrdinal: 1,
          lastRunOrdinal: 1,
          handoffIds: [],
          forkedFrom: null,
          createdAt: seededAt,
          updatedAt: seededAt,
        },
      },
      {
        ...event,
        id: EventId.make(`event:run-running:${run.id}`),
        type: "run.updated",
        runId: run.id,
        payload: { ...run, providerThreadId, status: "running", startedAt: seededAt },
      },
      {
        ...event,
        id: EventId.make(`event:turn-running:${run.id}`),
        type: "provider-turn.updated",
        payload: {
          id: ProviderTurnId.make(`turn:${run.id}`),
          providerThreadId,
          nodeId: run.rootNodeId!,
          runAttemptId: run.activeAttemptId,
          nativeTurnRef: { driver: adapter.driver, nativeId: "turn", strength: "strong" },
          ordinal: 1,
          status: "running",
          startedAt: seededAt,
          completedAt: null,
        },
      },
    ],
  });
});

it.effect("a member at work takes the message into its turn, and its card moves below it", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const thread = yield* openThread("thread:busy-member");
    yield* thread.send("model:codex/gpt-other Watch the deploy");
    const [member] = yield* thread.members;
    yield* startTurn((yield* orchestrator.getThreadProjection(member!)).runs[0]!);

    yield* thread.send("model:codex/gpt-other Also check the logs");
    const parent = yield* thread.read;
    assert.deepEqual(
      parent.turnItems.map((item) =>
        item.type === "user_message" ? item.text.split(" ").slice(1).join(" ") : item.type,
      ),
      ["Watch the deploy", "Also check the logs", "subagent"],
    );
    const child = yield* orchestrator.getThreadProjection(member!);
    assert.lengthOf(child.runs, 1);
    assert.deepEqual(
      child.turnItems.flatMap((item) =>
        item.type === "user_message" ? [[item.text, item.inputIntent]] : [],
      ),
      [
        ["Watch the deploy", "turn_start"],
        ["Also check the logs", "steer"],
      ],
    );
    assert.isUndefined(yield* channelNote(member!));
  }).pipe(Effect.provide(layerChannel)),
);

it.effect("a member that cannot take the message yet answers it on a card of its own", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const thread = yield* openThread("thread:starting-member");
    yield* thread.send("model:codex/gpt-other Watch the deploy");
    yield* thread.send("model:codex/gpt-other Also check the logs");
    const [member] = yield* thread.members;
    assert.deepEqual(yield* thread.members, [member, member]);
    assert.deepEqual(
      (yield* orchestrator.getThreadProjection(member!)).runs.map((run) => run.status),
      ["starting", "queued"],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("only a chip that directs sends the message to a child an agent started", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const thread = yield* openThread("thread:agent-started");
    yield* thread.send("Design two screens");
    const [hostRun] = (yield* thread.read).runs;
    yield* startTurn(hostRun!);
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make("delegate-screen"),
      parentThreadId: thread.threadId,
      parentRunId: hostRun!.id,
      parentNodeId: hostRun!.rootNodeId!,
      task: "Make the sign-in screen",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      completionWake: "always",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const [childThreadId] = yield* thread.members;
    yield* thread.answerLatest(childThreadId!, "Done");
    const sendChip = (text: string, directs: boolean) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`chip-${directs}`),
        threadId: thread.threadId,
        messageId: MessageId.make(`chip-message-${directs}`),
        text: `[Sign in](t3-context://v1/thread/thread_screen) ${text}`,
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "thread",
              contextId: ComposerContextId.make("thread_screen"),
              label: "Sign in",
              environmentId: EnvironmentId.make("environment:local"),
              threadId: childThreadId!,
              title: "Sign in",
              ...(directs ? { directs } : {}),
            },
          ],
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
    const askedOf = (threadId: ThreadId) =>
      orchestrator
        .getThreadProjection(threadId)
        .pipe(
          Effect.map(({ messages }) =>
            messages.flatMap(({ role, text }) => (role === "user" ? [text] : [])),
          ),
        );

    yield* sendChip("Larger button", true);
    assert.deepEqual(yield* askedOf(childThreadId!), ["Make the sign-in screen", "Larger button"]);
    let parent = yield* thread.read;
    assert.lengthOf(parent.runs, 1);
    const card = parent.subagents.find((task) => task.createdBy === "user");
    assert.equal(card?.childThreadId, childThreadId);
    assert.isNull(card?.runId);

    yield* sendChip("How is it going?", false);
    parent = yield* thread.read;
    assert.lengthOf(parent.runs, 2);
    assert.lengthOf(yield* askedOf(childThreadId!), 2);
  }).pipe(Effect.provide(layerTest)),
);
