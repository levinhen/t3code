// @effect-diagnostics nodeBuiltinImport:off - the keeper, its socket and the mock CLI are real processes and files.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  ClaudeSettings,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProcessKeeper from "@t3tools/provider-core/server/ProcessKeeper";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ClaudeAdapterV2 from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import { startKeeper } from "./keeperWorker.ts";
import * as ProviderKeeper from "./ProviderKeeper.ts";

const mockCliPath = NodePath.join(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../scripts/claude-mock-cli.ts",
);
const THREAD = ThreadId.make("thread:claude-hot-swap");
const NATIVE_SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROVIDER_THREAD_ID = ProviderThreadId.make("provider-thread:claude-hot-swap");
const PROVIDER_SESSION_ID = ProviderSessionId.make("provider-session:claude-hot-swap");
const MODEL = "claude-haiku-4-5-20251001";
const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);

const received = (requestLogPath: string) =>
  NodeFS.readFileSync(requestLogPath, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { readonly pid: number; readonly method: string });

const makeTurnInput = (input: {
  readonly runId: RunId;
  readonly attemptId: RunAttemptId;
  readonly providerTurnOrdinal: number;
  readonly text: string;
  readonly cwd: string;
  readonly model?: string;
  readonly restartContinuationOfRunId?: RunId;
  readonly continueInFlight?: true;
  readonly awaitedBackgroundTaskIds?: ReadonlyArray<string>;
}): ProviderAdapter.ProviderAdapterV2TurnInput => {
  const now = DateTime.nowUnsafe();
  const modelSelection = {
    instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
    model: input.model ?? MODEL,
  };
  return {
    appThread: {
      createdBy: "user",
      creationSource: "web",
      id: THREAD,
      projectId: ProjectId.make("project:claude-hot-swap"),
      title: "Hot swap test",
      providerInstanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: PROVIDER_THREAD_ID,
      lineage: {
        relationshipToParent: null,
        parentThreadId: null,
        rootThreadId: THREAD,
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
    threadId: THREAD,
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
      driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
      providerInstanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
      providerSessionId: PROVIDER_SESSION_ID,
      appThreadId: THREAD,
      ownerNodeId: null,
      nativeThreadRef: {
        driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
        nativeId: NATIVE_SESSION_ID,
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
    runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
      cwd: input.cwd,
      runtimeMode: "full-access",
      interactionMode: "default",
    }),
  };
};

const startServer = (input: {
  readonly scope: Scope.Closeable;
  readonly baseDir: string;
  readonly requestLogPath: string;
  readonly texts: Array<string>;
  readonly onText?: (text: string) => Effect.Effect<void>;
  readonly completed?: Deferred.Deferred<string>;
  readonly echoMode?: "early" | "result_only" | "none";
  readonly callStopHook?: boolean;
  readonly backgroundShell?: boolean;
  readonly onWake?: (
    request: ProviderContinuationRequests.ProviderContinuationRequest,
  ) => Effect.Effect<void>;
  readonly onProviderThread?: (
    providerThread: ProviderAdapter.ProviderAdapterV2TurnInput["providerThread"],
  ) => Effect.Effect<void>;
}) =>
  Effect.gen(function* () {
    const keeper = yield* ProviderKeeper.make().pipe(Scope.provide(input.scope));
    const queryRunner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner.pipe(
      Effect.provide(
        ClaudeAdapterV2.layerQueryRunner.pipe(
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
    const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
      instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
      settings: decodeClaudeSettings({ binaryPath: mockCliPath }),
      environment: {
        ...process.env,
        CLAUDE_CONFIG_DIR: NodePath.join(input.baseDir, "claude-config"),
        CLAUDE_MOCK_REQUEST_LOG: input.requestLogPath,
        CLAUDE_MOCK_ECHO_MODE: input.echoMode ?? "early",
        ...(input.callStopHook ? { CLAUDE_MOCK_CALL_STOP_HOOK: "1" } : {}),
        // The shell, not the turn, waits for the test's signal.
        ...(input.backgroundShell
          ? { CLAUDE_MOCK_BACKGROUND_SHELL: "1" }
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
        threadId: THREAD,
        providerSessionId: PROVIDER_SESSION_ID,
        modelSelection: {
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          model: MODEL,
        },
        runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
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
        if (event.type === "provider_thread.updated") {
          return input.onProviderThread?.(event.providerThread) ?? Effect.void;
        }
        if (event.type === "message.updated" && event.message.role === "assistant") {
          const text = event.message.text;
          if (text.length > 0 && input.texts.at(-1) !== text) {
            input.texts.push(text);
            return input.onText?.(text) ?? Effect.void;
          }
        }
        if (
          event.type === "provider_turn.updated" &&
          (event.providerTurn.status === "completed" ||
            event.providerTurn.status === "failed" ||
            event.providerTurn.status === "interrupted")
        ) {
          return input.completed === undefined
            ? Effect.void
            : Deferred.succeed(input.completed, event.providerTurn.status).pipe(Effect.asVoid);
        }
        return Effect.void;
      }),
      Effect.forkIn(input.scope),
    );
    return { keeper, session };
  });

const layer = (baseDir: string) =>
  ServerConfig.layerTest(process.cwd(), baseDir).pipe(
    Layer.provideMerge(
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, McpProviderSessions.layer),
    ),
  );

describe("ProviderKeeper with Claude", () => {
  it.live("hands a running Claude turn to the next server without restarting the CLI", () => {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "kp-claude-"));
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
      );
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const socketPath = ProviderKeeper.keeperSocketPath(stateDir);
      NodeFS.mkdirSync(NodePath.dirname(socketPath), { recursive: true });
      const keeper = yield* Effect.promise(() => startKeeper(socketPath));
      yield* Effect.addFinalizer(() => Effect.sync(() => keeper.close()));
      const requestLogPath = NodePath.join(baseDir, "requests.ndjson");

      const firstScope = yield* Scope.make();
      const firstTexts: Array<string> = [];
      const turnRunning = yield* Deferred.make<void>();
      const first = yield* startServer({
        scope: firstScope,
        baseDir,
        requestLogPath,
        texts: firstTexts,
        callStopHook: true,
        onText: (text) =>
          text.includes("before release") ? Deferred.succeed(turnRunning, undefined) : Effect.void,
      });
      yield* first.session
        .startTurn(
          makeTurnInput({
            runId: RunId.make("run:1"),
            attemptId: RunAttemptId.make("attempt:1"),
            providerTurnOrdinal: 1,
            text: "work",
            cwd: baseDir,
          }),
        )
        .pipe(Effect.provideService(ProcessKeeper.ProcessKeeper, first.keeper.processKeeper));
      yield* Deferred.await(turnRunning);
      const [cli] = keeper.processes();
      expect(cli).toBeDefined();

      expect(yield* first.keeper.holdRunningAgents(new Set([THREAD]))).toBe(1);
      yield* Scope.close(firstScope, Exit.void);
      expect(keeper.processes()).toEqual([{ pid: cli!.pid, held: true }]);

      const nextScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(nextScope, Exit.void));
      const nextTexts: Array<string> = [];
      const completed = yield* Deferred.make<string>();
      const next = yield* startServer({
        scope: nextScope,
        baseDir,
        requestLogPath,
        texts: nextTexts,
        completed,
        callStopHook: true,
      });
      const joined = yield* next.keeper.processKeeper.watchJoin!(NATIVE_SESSION_ID);
      // Restart continuation relaunches with `--resume` instead of `--session-id` and joins the turn.
      // A continuation that tells the agent about cancelled background work reaches the adapter
      // without restartContinuationOfRunId, and must join all the same.
      yield* next.session
        .startTurn(
          makeTurnInput({
            runId: RunId.make("run:2"),
            attemptId: RunAttemptId.make("attempt:2"),
            providerTurnOrdinal: 2,
            text: "Note: the T3 server restarted. Continue where you left off.",
            cwd: baseDir,
            continueInFlight: true,
          }),
        )
        .pipe(Effect.provideService(ProcessKeeper.ProcessKeeper, next.keeper.processKeeper));
      expect(keeper.processes()).toEqual([{ pid: cli!.pid, held: false }]);
      expect(yield* joined).toBe(true);
      process.kill(cli!.pid, "SIGUSR2");

      expect(yield* Deferred.await(completed)).toBe("completed");
      expect(firstTexts.join("")).toContain("before release.");
      expect(nextTexts.join("")).toContain("after release.");
      // One CLI process saw two initializes (hook replacement) and exactly one user prompt.
      const entries = received(requestLogPath);
      expect(entries.every((entry) => entry.pid === cli!.pid)).toBe(true);
      expect(entries.filter((entry) => entry.method === "initialize")).toHaveLength(2);
      expect(entries.filter((entry) => entry.method === "user")).toHaveLength(1);
    }).pipe(
      Effect.scoped,
      Effect.provide(layer(baseDir)),
      Effect.provideService(HostProcess.Platform, "darwin"),
    );
  });

  it.live("hands an idle Claude CLI running a background shell to the next server", () => {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "kp-claude-idle-"));
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
      );
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const socketPath = ProviderKeeper.keeperSocketPath(stateDir);
      NodeFS.mkdirSync(NodePath.dirname(socketPath), { recursive: true });
      const keeper = yield* Effect.promise(() => startKeeper(socketPath));
      yield* Effect.addFinalizer(() => Effect.sync(() => keeper.close()));
      const requestLogPath = NodePath.join(baseDir, "requests.ndjson");

      const firstScope = yield* Scope.make();
      const firstCompleted = yield* Deferred.make<string>();
      const first = yield* startServer({
        scope: firstScope,
        baseDir,
        requestLogPath,
        texts: [],
        completed: firstCompleted,
        backgroundShell: true,
      });
      yield* first.session
        .startTurn(
          makeTurnInput({
            runId: RunId.make("run:1"),
            attemptId: RunAttemptId.make("attempt:1"),
            providerTurnOrdinal: 1,
            text: "start a shell in the background",
            cwd: baseDir,
          }),
        )
        .pipe(Effect.provideService(ProcessKeeper.ProcessKeeper, first.keeper.processKeeper));
      // The turn ends while its shell runs on.
      expect(yield* Deferred.await(firstCompleted)).toBe("completed");
      const [cli] = keeper.processes();
      expect(cli).toBeDefined();

      expect(yield* first.keeper.holdRunningAgents(new Set([THREAD]))).toBe(1);
      yield* Scope.close(firstScope, Exit.void);
      expect(keeper.processes()).toEqual([{ pid: cli!.pid, held: true }]);

      const nextScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(nextScope, Exit.void));
      const nextCompleted = yield* Deferred.make<string>();
      const wake = yield* Deferred.make<ProviderContinuationRequests.ProviderContinuationRequest>();
      const shellAwaited = yield* Deferred.make<void>();
      const next = yield* startServer({
        scope: nextScope,
        baseDir,
        requestLogPath,
        texts: [],
        completed: nextCompleted,
        backgroundShell: true,
        onWake: (request) => Deferred.succeed(wake, request).pipe(Effect.asVoid),
        onProviderThread: (providerThread) =>
          providerThread.pendingBackgroundTasks?.some(
            (task) => task.taskId === "mockshell1" && task.awaited === true,
          )
            ? Deferred.succeed(shellAwaited, undefined).pipe(Effect.asVoid)
            : Effect.void,
      });
      const joined = yield* next.keeper.processKeeper.watchJoin!(NATIVE_SESSION_ID);
      yield* next.session
        .startTurn(
          makeTurnInput({
            runId: RunId.make("run:2"),
            attemptId: RunAttemptId.make("attempt:2"),
            providerTurnOrdinal: 2,
            text: "Note: the T3 server restarted, and this background work was cancelled.",
            cwd: baseDir,
            restartContinuationOfRunId: RunId.make("run:1"),
            continueInFlight: true,
            awaitedBackgroundTaskIds: ["mockshell1"],
          }),
        )
        .pipe(Effect.provideService(ProcessKeeper.ProcessKeeper, next.keeper.processKeeper));
      expect(yield* joined).toBe(true);
      // The continuation ends at once without telling the agent its shell was cancelled.
      expect(yield* Deferred.await(nextCompleted)).toBe("completed");
      expect(keeper.processes()).toEqual([{ pid: cli!.pid, held: false }]);
      // The agent awaited the shell before the swap, so the thread keeps waiting on it.
      yield* Deferred.await(shellAwaited);

      // The shell finishes under the next server, which learned of it from the replayed roster.
      process.kill(cli!.pid, "SIGUSR2");
      const offered = yield* Deferred.await(wake);
      expect(offered.threadId).toBe(THREAD);
      expect(offered.notification).toBeDefined();

      const entries = received(requestLogPath);
      expect(entries.every((entry) => entry.pid === cli!.pid)).toBe(true);
      expect(entries.filter((entry) => entry.method === "user")).toHaveLength(1);
    }).pipe(
      Effect.scoped,
      Effect.provide(layer(baseDir)),
      Effect.provideService(HostProcess.Platform, "darwin"),
    );
  });

  it.live("adopts the running prompt uuid and started state in result_only echo mode", () => {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "kp-claude-"));
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
      );
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const socketPath = ProviderKeeper.keeperSocketPath(stateDir);
      NodeFS.mkdirSync(NodePath.dirname(socketPath), { recursive: true });
      const keeper = yield* Effect.promise(() => startKeeper(socketPath));
      yield* Effect.addFinalizer(() => Effect.sync(() => keeper.close()));
      const requestLogPath = NodePath.join(baseDir, "requests.ndjson");

      const firstScope = yield* Scope.make();
      const turnRunning = yield* Deferred.make<void>();
      const first = yield* startServer({
        scope: firstScope,
        baseDir,
        requestLogPath,
        texts: [],
        echoMode: "result_only",
        onText: (text) =>
          text.includes("before release") ? Deferred.succeed(turnRunning, undefined) : Effect.void,
      });
      yield* first.session
        .startTurn(
          makeTurnInput({
            runId: RunId.make("run:1"),
            attemptId: RunAttemptId.make("attempt:1"),
            providerTurnOrdinal: 1,
            text: "work",
            cwd: baseDir,
          }),
        )
        .pipe(Effect.provideService(ProcessKeeper.ProcessKeeper, first.keeper.processKeeper));
      yield* Deferred.await(turnRunning);
      const [cli] = keeper.processes();

      expect(yield* first.keeper.holdRunningAgents(new Set([THREAD]))).toBe(1);
      yield* Scope.close(firstScope, Exit.void);

      const nextScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(nextScope, Exit.void));
      const nextTexts: Array<string> = [];
      const completed = yield* Deferred.make<string>();
      const next = yield* startServer({
        scope: nextScope,
        baseDir,
        requestLogPath,
        texts: nextTexts,
        completed,
        echoMode: "result_only",
      });
      yield* next.session
        .startTurn(
          makeTurnInput({
            runId: RunId.make("run:2"),
            attemptId: RunAttemptId.make("attempt:2"),
            providerTurnOrdinal: 2,
            text: "Continue where you left off.",
            cwd: baseDir,
            restartContinuationOfRunId: RunId.make("run:1"),
            continueInFlight: true,
          }),
        )
        .pipe(Effect.provideService(ProcessKeeper.ProcessKeeper, next.keeper.processKeeper));
      process.kill(cli!.pid, "SIGUSR2");

      // Without adopting promptUuid + promptStarted, command_lifecycle(completed) fails the turn
      // with "acknowledged the message but never started a turn for it" or drops the result.
      expect(yield* Deferred.await(completed)).toBe("completed");
      expect(nextTexts.join("")).toContain("after release.");
      expect(received(requestLogPath).filter((entry) => entry.method === "user")).toHaveLength(1);
    }).pipe(
      Effect.scoped,
      Effect.provide(layer(baseDir)),
      Effect.provideService(HostProcess.Platform, "darwin"),
    );
  });

  it.live("is taken over only by a compatible Claude launch speaking its protocol", () => {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "kp-claude-"));
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
      );
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const socketPath = ProviderKeeper.keeperSocketPath(stateDir);
      NodeFS.mkdirSync(NodePath.dirname(socketPath), { recursive: true });
      const keeper = yield* Effect.promise(() => startKeeper(socketPath));
      yield* Effect.addFinalizer(() => Effect.sync(() => keeper.close()));
      const requestLogPath = NodePath.join(baseDir, "requests.ndjson");

      const firstScope = yield* Scope.make();
      const turnRunning = yield* Deferred.make<void>();
      const first = yield* startServer({
        scope: firstScope,
        baseDir,
        requestLogPath,
        texts: [],
        onText: () => Deferred.succeed(turnRunning, undefined),
      });
      yield* first.session
        .startTurn(
          makeTurnInput({
            runId: RunId.make("run:1"),
            attemptId: RunAttemptId.make("attempt:1"),
            providerTurnOrdinal: 1,
            text: "work",
            cwd: baseDir,
          }),
        )
        .pipe(Effect.provideService(ProcessKeeper.ProcessKeeper, first.keeper.processKeeper));
      yield* Deferred.await(turnRunning);
      const [cli] = keeper.processes();
      expect(yield* first.keeper.holdRunningAgents(new Set([THREAD]))).toBe(1);
      yield* Scope.close(firstScope, Exit.void);

      // An ACP server asking for the same session key leaves the held Claude CLI untouched.
      const acpScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(acpScope, Exit.void));
      const acp = yield* ProviderKeeper.make().pipe(Scope.provide(acpScope));
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const other = yield* acp.processKeeper
        .spawner({
          protocol: "acp",
          fallback: spawner,
          sessionKey: NATIVE_SESSION_ID,
          threadId: THREAD,
        })
        .spawn(ChildProcess.make(process.execPath, ["-e", "setTimeout(() => {}, 60000)"]))
        .pipe(Scope.provide(acpScope));
      expect(keeper.processes()).toEqual([
        { pid: cli!.pid, held: true },
        { pid: Number(other.pid), held: false },
      ]);

      // A Claude launch with a different model refuses adoption and spawns a fresh CLI.
      const nextScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(nextScope, Exit.void));
      const nextRunning = yield* Deferred.make<void>();
      const next = yield* startServer({
        scope: nextScope,
        baseDir,
        requestLogPath,
        texts: [],
        onText: () => Deferred.succeed(nextRunning, undefined),
      });
      yield* next.session
        .startTurn(
          makeTurnInput({
            runId: RunId.make("run:2"),
            attemptId: RunAttemptId.make("attempt:2"),
            providerTurnOrdinal: 2,
            text: "different model",
            cwd: baseDir,
            model: "claude-sonnet-4-5-20250929",
            restartContinuationOfRunId: RunId.make("run:1"),
            continueInFlight: true,
          }),
        )
        .pipe(Effect.provideService(ProcessKeeper.ProcessKeeper, next.keeper.processKeeper));
      expect(keeper.processes().some((proc) => proc.pid === cli!.pid)).toBe(false);
      yield* Deferred.await(nextRunning);
      const pids = new Set(received(requestLogPath).map((entry) => entry.pid));
      expect(pids.size).toBe(2);
    }).pipe(
      Effect.scoped,
      Effect.provide(layer(baseDir)),
      Effect.provideService(HostProcess.Platform, "darwin"),
    );
  });
});
