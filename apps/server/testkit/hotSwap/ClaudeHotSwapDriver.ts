// oxlint-disable effecttsgo/node-builtin-import -- the mock CLI is a real process.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { MessageId, NodeId, ProjectId, ProviderSessionId, ProviderThreadId, RunAttemptId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProcessKeeper from "@t3tools/provider-core/server/ProcessKeeper";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";
import { expect } from "@effect/vitest";

import * as ClaudeAdapter from "../../src/orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as PortScanner from "../../src/preview/PortScanner.ts";
import * as ProviderKeeper from "../../src/providerKeeper/ProviderKeeper.ts";
import { dieOnErrors, type HotSwapDriver, readRequestLog } from "./HotSwapHarness.ts";

const mockCliPath = NodePath.join(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../scripts/claude-mock-cli.ts",
);
export const CLAUDE_THREAD = ThreadId.make("thread:claude-hot-swap");
export const CLAUDE_NATIVE_SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROVIDER_THREAD_ID = ProviderThreadId.make("provider-thread:claude-hot-swap");
const PROVIDER_SESSION_ID = ProviderSessionId.make("provider-session:claude-hot-swap");
const MODEL = "claude-haiku-4-5-20251001";
const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);

export const claudeRequestLog = (baseDir: string) =>
  NodePath.join(baseDir, "claude-requests.ndjson");

export const makeClaudeTurnInput = (input: {
  readonly runId: RunId;
  readonly attemptId: RunAttemptId;
  readonly providerTurnOrdinal: number;
  readonly text: string;
  readonly cwd: string;
  readonly model?: string;
  readonly restartContinuationOfRunId?: RunId;
  readonly continueInFlight?: true;
  readonly awaitedBackgroundTaskIds?: ReadonlyArray<string>;
}): ProviderAdapter.ProviderAdapterTurnInput => {
  const now = DateTime.nowUnsafe();
  const modelSelection = {
    instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
    model: input.model ?? MODEL,
  };
  return {
    appThread: {
      createdBy: "user",
      creationSource: "web",
      id: CLAUDE_THREAD,
      projectId: ProjectId.make("project:claude-hot-swap"),
      title: "Hot swap test",
      providerInstanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: PROVIDER_THREAD_ID,
      lineage: {
        relationshipToParent: null,
        parentThreadId: null,
        rootThreadId: CLAUDE_THREAD,
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    threadId: CLAUDE_THREAD,
    runId: input.runId,
    runOrdinal: input.providerTurnOrdinal,
    providerTurnOrdinal: input.providerTurnOrdinal,
    ...(input.restartContinuationOfRunId === undefined
      ? {}
      : { restartContinuationOfRunId: input.restartContinuationOfRunId }),
    ...(input.continueInFlight === undefined ? {} : { continueInFlight: input.continueInFlight }),
    ...(input.awaitedBackgroundTaskIds === undefined
      ? {}
      : { awaitedBackgroundTaskIds: input.awaitedBackgroundTaskIds }),
    attemptId: input.attemptId,
    rootNodeId: NodeId.make(`node:${input.runId}`),
    providerThread: {
      id: PROVIDER_THREAD_ID,
      driver: ClaudeAdapter.CLAUDE_PROVIDER,
      providerInstanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
      providerSessionId: PROVIDER_SESSION_ID,
      appThreadId: CLAUDE_THREAD,
      ownerNodeId: null,
      nativeThreadRef: {
        driver: ClaudeAdapter.CLAUDE_PROVIDER,
        nativeId: CLAUDE_NATIVE_SESSION_ID,
        strength: "strong",
      },
      nativeConversationHeadRef: null,
      nativeMetadata: { title: "Hot swap test" },
      status: "active",
      firstRunOrdinal: null,
      lastRunOrdinal: null,
      handoffIds: [],
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
    },
    message: {
      messageId: MessageId.make(`msg:${input.runId}`),
      text: input.text,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
    },
    modelSelection,
    runtimePolicy: ProviderAdapter.ProviderAdapterRuntimePolicy.make({
      cwd: input.cwd,
      runtimeMode: "full-access",
      interactionMode: "default",
    }),
  };
};

/** One server: its own keeper connection and a real Claude adapter session on the mock CLI. */
export const startClaudeServer = (input: {
  readonly scope: Scope.Closeable;
  readonly baseDir: string;
  readonly requestLogPath: string;
  readonly texts: Array<string>;
  readonly onText?: (text: string) => Effect.Effect<void>;
  readonly completed?: Deferred.Deferred<string>;
  readonly echoMode?: "early" | "result_only" | "none";
  readonly callStopHook?: boolean;
  readonly backgroundShell?: boolean;
  readonly backgroundSubagent?: boolean;
  readonly events?: Array<ProviderAdapter.ProviderAdapterEvent>;
  readonly onEvent?: (event: ProviderAdapter.ProviderAdapterEvent) => Effect.Effect<void>;
  readonly onWake?: (
    request: ProviderContinuationRequests.ProviderContinuationRequest,
  ) => Effect.Effect<void>;
  readonly onProviderThread?: (
    providerThread: ProviderAdapter.ProviderAdapterTurnInput["providerThread"],
  ) => Effect.Effect<void>;
}) =>
  Effect.gen(function* () {
    const keeper = yield* ProviderKeeper.make().pipe(Scope.provide(input.scope));
    const queryRunner = yield* ClaudeAdapter.ClaudeAgentSdkQueryRunner.pipe(
      Effect.provide(
        ClaudeAdapter.layerQueryRunner.pipe(
          Layer.provide(PortScanner.layerTest),
          Layer.provide(
            Layer.succeed(ProviderEventLoggers.ProviderEventLoggers, {
              native: undefined,
              canonical: undefined,
            }),
          ),
          Layer.provide(Layer.succeed(ProcessKeeper.ProcessKeeper, keeper.processKeeper)),
        ),
      ),
    );
    const idAllocator = yield* IdAllocator.IdAllocatorV2.pipe(Effect.provide(IdAllocator.layer));
    const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
      instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
      settings: decodeClaudeSettings({ binaryPath: mockCliPath }),
      environment: {
        ...process.env,
        CLAUDE_CONFIG_DIR: NodePath.join(input.baseDir, "claude-config"),
        CLAUDE_MOCK_REQUEST_LOG: input.requestLogPath,
        CLAUDE_MOCK_ECHO_MODE: input.echoMode ?? "early",
        CLAUDE_MOCK_HELPER: "1",
        ...(input.callStopHook ? { CLAUDE_MOCK_CALL_STOP_HOOK: "1" } : {}),
        // The shell or subagent, not the turn, waits for the test's signal.
        ...(input.backgroundShell ? { CLAUDE_MOCK_BACKGROUND_SHELL: "1" } : {}),
        ...(input.backgroundSubagent ? { CLAUDE_MOCK_BACKGROUND_SUBAGENT: "1" } : {}),
        ...(input.backgroundShell || input.backgroundSubagent
          ? {}
          : { CLAUDE_MOCK_WAIT_FOR_SIGUSR2: "1" }),
      },
      ...(input.onWake === undefined ? {} : { continuationRequests: { offer: input.onWake } }),
      attachmentsDir: NodePath.join(input.baseDir, "attachments"),
      fileSystem: yield* FileSystem.FileSystem,
      path: yield* Path.Path,
      random: yield* SecureRandom.SecureRandom,
      idAllocator,
      queryRunner,
    }).pipe(
      Effect.provideService(ProcessKeeper.ProcessKeeper, keeper.processKeeper),
      Scope.provide(input.scope),
    );
    const session = yield* adapter
      .openSession({
        threadId: CLAUDE_THREAD,
        providerSessionId: PROVIDER_SESSION_ID,
        modelSelection: {
          instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
          model: MODEL,
        },
        runtimePolicy: ProviderAdapter.ProviderAdapterRuntimePolicy.make({
          cwd: input.baseDir,
          runtimeMode: "full-access",
          interactionMode: "default",
        }),
      })
      .pipe(
        Effect.provideService(ProcessKeeper.ProcessKeeper, keeper.processKeeper),
        Scope.provide(input.scope),
      );
    yield* session.events.pipe(
      Stream.runForEach((event) => {
        input.events?.push(event);
        const observed = input.onEvent?.(event) ?? Effect.void;
        if (event.type === "provider_thread.updated") {
          return Effect.andThen(
            observed,
            input.onProviderThread?.(event.providerThread) ?? Effect.void,
          );
        }
        if (event.type === "message.updated" && event.message.role === "assistant") {
          const text = event.message.text;
          if (text.length > 0 && input.texts.at(-1) !== text) {
            input.texts.push(text);
            return Effect.andThen(observed, input.onText?.(text) ?? Effect.void);
          }
        }
        if (
          event.type === "provider_turn.updated" &&
          (event.providerTurn.status === "completed" ||
            event.providerTurn.status === "failed" ||
            event.providerTurn.status === "interrupted") &&
          input.completed !== undefined
        ) {
          return Effect.andThen(
            observed,
            Deferred.succeed(input.completed, event.providerTurn.status),
          );
        }
        return observed;
      }),
      Effect.forkIn(input.scope),
    );
    const startTurn = (turn: ProviderAdapter.ProviderAdapterTurnInput) =>
      session
        .startTurn(turn)
        .pipe(Effect.provideService(ProcessKeeper.ProcessKeeper, keeper.processKeeper));
    return { keeper, session, startTurn };
  });

export type ClaudeHotSwapState =
  | "turn running"
  | "idle, background shell"
  | "idle, background subagent";

const RUN_1 = RunId.make("run:1");

const continuation = (baseDir: string, awaitedBackgroundTaskIds?: ReadonlyArray<string>) =>
  makeClaudeTurnInput({
    runId: RunId.make("run:2"),
    attemptId: RunAttemptId.make("attempt:2"),
    providerTurnOrdinal: 2,
    text: "Note: the T3 server restarted. Continue where you left off.",
    cwd: baseDir,
    restartContinuationOfRunId: RUN_1,
    continueInFlight: true,
    ...(awaitedBackgroundTaskIds === undefined ? {} : { awaitedBackgroundTaskIds }),
  });

const sourceRun = (baseDir: string, text: string) =>
  makeClaudeTurnInput({
    runId: RUN_1,
    attemptId: RunAttemptId.make("attempt:1"),
    providerTurnOrdinal: 1,
    text,
    cwd: baseDir,
  });

/** The subagent's child thread as the first server placed it, by test directory. */
const childThreads = new Map<string, ThreadId | null | undefined>();

export const claudeHotSwapDriver: HotSwapDriver<ClaudeHotSwapState> = {
  nativeSessionId: () => CLAUDE_NATIVE_SESSION_ID,
  threadId: CLAUDE_THREAD,
  received: (baseDir) => {
    const entries = readRequestLog<{ readonly method: string }>(claudeRequestLog(baseDir));
    return {
      prompts: entries.filter((entry) => entry.method === "user").length,
      cancels: entries.filter((entry) => entry.method === "interrupt").length,
    };
  },
  start: ({ scope, baseDir, state }) =>
    Effect.gen(function* () {
      const requestLogPath = claudeRequestLog(baseDir);
      const texts: Array<string> = [];
      const events: Array<ProviderAdapter.ProviderAdapterEvent> = [];
      const completed = yield* Deferred.make<string>();
      const running = yield* Deferred.make<void>();
      const wake = yield* Deferred.make<ProviderContinuationRequests.ProviderContinuationRequest>();
      const shellAwaited = yield* Deferred.make<void>();
      const subagentEnded = yield* Deferred.make<ThreadId | null>();
      const server = yield* startClaudeServer({
        scope,
        baseDir,
        requestLogPath,
        texts,
        events,
        completed,
        callStopHook: state === "turn running",
        backgroundShell: state === "idle, background shell",
        backgroundSubagent: state === "idle, background subagent",
        onText: (text) =>
          text.includes("before release") ? Deferred.succeed(running, undefined) : Effect.void,
        onWake: (request) => Deferred.succeed(wake, request).pipe(Effect.asVoid),
        onProviderThread: (providerThread) =>
          providerThread.pendingBackgroundTasks?.some(
            (task) => task.taskId === "mockshell1" && task.awaited === true,
          )
            ? Deferred.succeed(shellAwaited, undefined).pipe(Effect.asVoid)
            : Effect.void,
        onEvent: (event) =>
          event.type === "subagent.updated" && event.subagent.status === "completed"
            ? Deferred.succeed(subagentEnded, event.subagent.childThreadId).pipe(Effect.asVoid)
            : Effect.void,
      });
      const wokeWithNotification = Effect.gen(function* () {
        const offered = yield* Deferred.await(wake);
        expect(offered.threadId).toBe(CLAUDE_THREAD);
        expect(offered.notification).toBeDefined();
      });
      switch (state) {
        case "turn running":
          return {
            keeper: server.keeper,
            enterState: server
              .startTurn(sourceRun(baseDir, "work"))
              .pipe(Effect.andThen(Deferred.await(running))),
            continueRun: server.startTurn(continuation(baseDir)),
            workEnded: Effect.gen(function* () {
              expect(yield* Deferred.await(completed)).toBe("completed");
              expect(texts.join("")).toContain("after release.");
              // Unlike a prompt, the next server's initialize reaches the CLI: it replaces the hooks.
              const initializes = readRequestLog<{ readonly method: string }>(
                requestLogPath,
              ).filter((entry) => entry.method === "initialize");
              expect(initializes).toHaveLength(2);
            }),
          };
        case "idle, background shell":
          return {
            keeper: server.keeper,
            // The turn ends while its shell runs on.
            enterState: server
              .startTurn(sourceRun(baseDir, "start a shell in the background"))
              .pipe(Effect.andThen(Deferred.await(completed))),
            continueRun: Effect.gen(function* () {
              yield* server.startTurn(continuation(baseDir, ["mockshell1"]));
              // The continuation ends at once without telling the agent its shell was cancelled,
              // and the thread keeps waiting on the shell the agent awaited before the swap.
              yield* Deferred.await(completed);
              yield* Deferred.await(shellAwaited);
            }),
            workEnded: wokeWithNotification,
          };
        case "idle, background subagent": {
          const firstChildThread = () =>
            events.flatMap((event) =>
              event.type === "subagent.updated" ? [event.subagent.childThreadId] : [],
            )[0];
          return {
            keeper: server.keeper,
            enterState: server
              .startTurn(sourceRun(baseDir, "start a subagent in the background"))
              .pipe(
                Effect.andThen(Deferred.await(completed)),
                Effect.tap(() => Effect.sync(() => childThreads.set(baseDir, firstChildThread()))),
              ),
            continueRun: server
              .startTurn(continuation(baseDir))
              .pipe(Effect.andThen(Deferred.await(completed))),
            // The next server places the subagent's later frames in the same child thread.
            workEnded: Effect.gen(function* () {
              yield* wokeWithNotification;
              const childThreadId = yield* Deferred.await(subagentEnded);
              expect(childThreadId).toBe(childThreads.get(baseDir));
              expect(
                events.some(
                  (event) =>
                    event.type === "message.updated" &&
                    event.message.threadId === childThreadId &&
                    event.message.text.includes("sub step 2"),
                ),
              ).toBe(true);
            }),
          };
        }
      }
    }).pipe(Effect.map(dieOnErrors), Effect.orDie),
};
