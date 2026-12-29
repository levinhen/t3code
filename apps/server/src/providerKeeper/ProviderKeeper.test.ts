// @effect-diagnostics nodeBuiltinImport:off - the keeper, its socket and the mock agent are real processes and files.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { releaseProcessGroup } from "@t3tools/provider-core/server/processGroup";
import * as ProcessKeeper from "@t3tools/provider-core/server/ProcessKeeper";
import { AgentScopeThreadId } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { makeRestartLogRecorder } from "../observability/RestartLog.testkit.ts";
import { type KeeperHandle, startKeeper } from "./keeperWorker.ts";
import * as ProviderKeeper from "./ProviderKeeper.ts";

const mockAgentPath = NodePath.join(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../scripts/acp-mock-agent.ts",
);

const received = (requestLogPath: string) =>
  NodeFS.readFileSync(requestLogPath, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => (JSON.parse(line) as { readonly method?: string }).method)
    .filter((method) => method !== undefined);

const THREAD = "thread-1";

/** One server: its own keeper connection and an ACP runtime spawned through it. */
const startServer = (input: {
  readonly scope: Scope.Closeable;
  readonly requestLogPath: string;
  readonly resumeSessionId?: string;
  readonly args?: ReadonlyArray<string>;
  readonly texts: Array<string>;
  readonly onText?: (text: string) => Effect.Effect<void>;
  /** Like agy: the prompt ends while a command it started runs on and reports back later. */
  readonly commandOutlivesPrompt?: boolean;
}) =>
  Effect.gen(function* () {
    const keeper = yield* ProviderKeeper.make().pipe(Scope.provide(input.scope));
    const runtime = yield* AcpSessionRuntime.make({
      spawn: {
        command: process.execPath,
        args: [mockAgentPath, ...(input.args ?? [])],
        env: {
          T3_ACP_SESSION_LIFECYCLE: "1",
          T3_ACP_REQUEST_LOG_PATH: input.requestLogPath,
          ...(input.commandOutlivesPrompt === true
            ? { T3_ACP_COMMAND_OUTLIVES_PROMPT: "1" }
            : { T3_ACP_PROMPT_WAIT_FOR_SIGUSR2: "1" }),
        },
      },
      ...(input.commandOutlivesPrompt === true ? { handOffIdle: true } : {}),
      cwd: process.cwd(),
      clientInfo: { name: "t3-test", version: "0.0.0" },
      authMethodId: "test",
      ...(input.resumeSessionId === undefined
        ? {}
        : { resumeSessionId: input.resumeSessionId, resumeMethod: "resume" as const }),
    }).pipe(
      Effect.provideService(ProcessKeeper.ProcessKeeper, keeper.processKeeper),
      Effect.provideService(AgentScopeThreadId, THREAD),
      Scope.provide(input.scope),
    );
    yield* runtime.handleSessionUpdate((notification) => {
      if (
        notification.update.sessionUpdate !== "agent_message_chunk" ||
        notification.update.content.type !== "text"
      ) {
        return Effect.void;
      }
      input.texts.push(notification.update.content.text);
      return input.onText?.(notification.update.content.text) ?? Effect.void;
    });
    yield* runtime.getEvents().pipe(
      Stream.runForEach((event) =>
        event._tag === "EventStreamBarrier"
          ? Deferred.succeed(event.acknowledge, undefined)
          : Effect.void,
      ),
      Effect.forkIn(input.scope),
    );
    const started = yield* runtime.start().pipe(Scope.provide(input.scope));
    return { keeper, runtime, started };
  });

const layer = (baseDir: string) =>
  ServerConfig.layerTest(process.cwd(), baseDir).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

describe("ProviderKeeper", () => {
  it.live("hands a running ACP turn to the next server without restarting the agent", () => {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "kp-"));
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
      );
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const socketPath = ProviderKeeper.keeperSocketPath(stateDir);
      NodeFS.mkdirSync(NodePath.dirname(socketPath), { recursive: true });
      const keeper: KeeperHandle = yield* Effect.promise(() => startKeeper(socketPath));
      yield* Effect.addFinalizer(() => Effect.sync(() => keeper.close()));
      const requestLogPath = NodePath.join(baseDir, "requests.ndjson");

      const firstScope = yield* Scope.make();
      const firstTexts: Array<string> = [];
      const turnRunning = yield* Deferred.make<void>();
      const first = yield* startServer({
        scope: firstScope,
        requestLogPath,
        texts: firstTexts,
        onText: (text) =>
          text.startsWith("before release")
            ? Deferred.succeed(turnRunning, undefined)
            : Effect.void,
      });
      const firstPrompt = yield* first.runtime
        .prompt({ prompt: [{ type: "text", text: "work" }] })
        .pipe(Effect.forkChild);
      yield* Deferred.await(turnRunning);
      const [agent] = keeper.processes();

      expect(yield* first.keeper.holdRunningAgents(new Set([THREAD]))).toBe(1);
      // Shutdown still closes the session: that must neither reach the agent nor wait on it.
      expect(Exit.isFailure(yield* Effect.exit(first.runtime.closeSession()))).toBe(true);
      // The first server shuts down as usual; its stop only ends its own view of the agent.
      yield* Scope.close(firstScope, Exit.void);
      yield* Fiber.await(firstPrompt);
      expect(keeper.processes()).toEqual([{ pid: agent!.pid, held: true }]);

      const nextScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(nextScope, Exit.void));
      const nextTexts: Array<string> = [];
      const next = yield* startServer({
        scope: nextScope,
        requestLogPath,
        resumeSessionId: first.started.sessionId,
        texts: nextTexts,
      });
      expect(next.started.sessionId).toBe(first.started.sessionId);
      expect(keeper.processes()).toEqual([{ pid: agent!.pid, held: false }]);

      const continued = yield* next.runtime
        .prompt({ prompt: [{ type: "text", text: "Continue" }] }, { continueInFlight: true })
        .pipe(Effect.forkChild);
      process.kill(agent!.pid, "SIGUSR2");
      const response = yield* Fiber.join(continued);

      expect(response.stopReason).toBe("end_turn");
      expect(firstTexts).toEqual(["before release. "]);
      expect(nextTexts.join("")).toContain("after release. ");
      // One agent process saw one handshake and one prompt: the turn never restarted.
      expect(received(requestLogPath)).toEqual(["initialize", "session/new", "session/prompt"]);
    }).pipe(
      Effect.scoped,
      Effect.provide(layer(baseDir)),
      Effect.provideService(HostProcess.Platform, "darwin"),
    );
  });

  it.live("hands over an idle ACP agent whose command outlives its prompt", () => {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "kp-"));
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
      );
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const socketPath = ProviderKeeper.keeperSocketPath(stateDir);
      NodeFS.mkdirSync(NodePath.dirname(socketPath), { recursive: true });
      const keeper: KeeperHandle = yield* Effect.promise(() => startKeeper(socketPath));
      yield* Effect.addFinalizer(() => Effect.sync(() => keeper.close()));
      const requestLogPath = NodePath.join(baseDir, "requests.ndjson");

      const firstScope = yield* Scope.make();
      const first = yield* startServer({
        scope: firstScope,
        requestLogPath,
        texts: [],
        commandOutlivesPrompt: true,
      });
      const ended = yield* first.runtime.prompt({ prompt: [{ type: "text", text: "build" }] });
      expect(ended.stopReason).toBe("end_turn");
      const [agent] = keeper.processes();

      // No prompt is open, but the continued thread still waits on the command.
      expect(yield* first.keeper.holdRunningAgents(new Set([THREAD]))).toBe(1);
      yield* Scope.close(firstScope, Exit.void);
      expect(keeper.processes()).toEqual([{ pid: agent!.pid, held: true }]);

      const nextScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(nextScope, Exit.void));
      const nextTexts: Array<string> = [];
      const replied = yield* Deferred.make<void>();
      const next = yield* startServer({
        scope: nextScope,
        requestLogPath,
        resumeSessionId: first.started.sessionId,
        texts: nextTexts,
        onText: () => Deferred.succeed(replied, undefined),
        commandOutlivesPrompt: true,
      });
      let joined = false;
      const continued = yield* next.runtime.prompt(
        { prompt: [{ type: "text", text: "Continue" }] },
        {
          continueInFlight: true,
          onJoined: Effect.sync(() => {
            joined = true;
          }),
        },
      );
      expect(continued.stopReason).toBe("end_turn");
      expect(joined).toBe(true);

      // The command ends after the swap: the same agent reports it to the next server.
      process.kill(agent!.pid, "SIGUSR2");
      yield* Deferred.await(replied);
      expect(nextTexts.join("")).toContain("the command finished. ");
      expect(received(requestLogPath)).toEqual(["initialize", "session/new", "session/prompt"]);
    }).pipe(
      Effect.scoped,
      Effect.provide(layer(baseDir)),
      Effect.provideService(HostProcess.Platform, "darwin"),
    );
  });

  it.live.each([
    { reason: "launch-changed", args: ["--new-flag"], exits: false },
    { reason: "exited", args: [], exits: true },
  ])("records why a held agent was not taken over: $reason", ({ reason, args, exits }) => {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "kp-"));
    const log = makeRestartLogRecorder();
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
      );
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const socketPath = ProviderKeeper.keeperSocketPath(stateDir);
      NodeFS.mkdirSync(NodePath.dirname(socketPath), { recursive: true });
      const exited = yield* Deferred.make<void>();
      const keeper: KeeperHandle = yield* Effect.promise(() =>
        startKeeper(socketPath, { onProcessExit: () => Deferred.doneUnsafe(exited, Exit.void) }),
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => keeper.close()));
      const requestLogPath = NodePath.join(baseDir, "requests.ndjson");

      const firstScope = yield* Scope.make();
      const first = yield* startServer({
        scope: firstScope,
        requestLogPath,
        texts: [],
        commandOutlivesPrompt: true,
      });
      yield* first.runtime.prompt({ prompt: [{ type: "text", text: "build" }] });
      const [agent] = keeper.processes();
      expect(yield* first.keeper.holdRunningAgents(new Set([THREAD]))).toBe(1);
      yield* Scope.close(firstScope, Exit.void);
      // The next server is another process, where signals to the held agent reach it.
      releaseProcessGroup(agent!.pid);
      if (exits) {
        process.kill(agent!.pid, "SIGKILL");
        yield* Deferred.await(exited);
      }

      const nextScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(nextScope, Exit.void));
      yield* startServer({
        scope: nextScope,
        requestLogPath,
        resumeSessionId: first.started.sessionId,
        args,
        texts: [],
        commandOutlivesPrompt: true,
      });
      expect(log.entries).toEqual([
        { event: "handover", threadId: THREAD, outcome: "held" },
        { event: "takeover-refused", protocol: "acp", threadId: THREAD, reason },
      ]);
    }).pipe(
      log.provide,
      Effect.scoped,
      Effect.provide(layer(baseDir)),
      Effect.provideService(HostProcess.Platform, "darwin"),
    );
  });

  it.live("ends the helpers an agent leaves in its group when it exits", () => {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "kp-"));
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
      );
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const socketPath = ProviderKeeper.keeperSocketPath(stateDir);
      NodeFS.mkdirSync(NodePath.dirname(socketPath), { recursive: true });
      const keeper = yield* Effect.promise(() => startKeeper(socketPath));
      yield* Effect.addFinalizer(() => Effect.sync(() => keeper.close()));
      const server = yield* ProviderKeeper.make();
      const spawn = yield* server.processKeeper.prepareChildSpawner!({ protocol: "claude" });

      // The helper holds the only write end of a FIFO, so the reader ends exactly when it dies.
      const fifo = NodePath.join(baseDir, "helper.fifo");
      NodeChildProcess.execFileSync("mkfifo", [fifo]);
      const reader = NodeFS.createReadStream(fifo);
      reader.on("data", () => {});
      const helperGone = new Promise<void>((resolve) => reader.once("end", () => resolve()));
      const agent = spawn!({
        command: "/bin/sh",
        args: ["-c", 'exec 3>"$0"; sleep 60 >&3 & exit 0', fifo],
      });
      yield* Effect.promise(() => new Promise((resolve) => agent.once("exit", resolve)));
      yield* Effect.promise(() => helperGone);
    }).pipe(
      Effect.scoped,
      Effect.provide(layer(baseDir)),
      Effect.provideService(HostProcess.Platform, "darwin"),
    );
  });

  it.live("ends an agent whose keeper died", () => {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "kp-"));
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
      );
      // No keeper listens yet, so the server starts a real one it can lose.
      const server = yield* ProviderKeeper.make();
      const spawn = yield* server.processKeeper.prepareChildSpawner!({ protocol: "claude" });

      // The agent holds the only write end of a FIFO, so the reader ends exactly when it dies.
      const fifo = NodePath.join(baseDir, "agent.fifo");
      NodeChildProcess.execFileSync("mkfifo", [fifo]);
      const reader = NodeFS.createReadStream(fifo);
      reader.on("data", () => {});
      const agentReady = new Promise<void>((resolve) => reader.once("open", () => resolve()));
      const agentGone = new Promise<void>((resolve) => reader.once("end", () => resolve()));
      const agent = spawn!({
        command: "/bin/sh",
        args: ["-c", 'exec 3>"$0"; exec sleep 600', fifo],
      });
      yield* Effect.promise(
        () => new Promise<void>((resolve) => agent.once("spawn", () => resolve())),
      );
      const keeperPid = Number(
        NodeChildProcess.execFileSync("ps", ["-o", "ppid=", "-p", String(agent.pid)], {
          encoding: "utf8",
        }).trim(),
      );

      // Opening a FIFO waits for its other end: an agent killed before that would never end the reader.
      yield* Effect.promise(() => agentReady);
      process.kill(keeperPid, "SIGKILL");
      yield* Effect.promise(() => agentGone);
    }).pipe(
      Effect.scoped,
      Effect.provide(layer(baseDir)),
      Effect.provideService(HostProcess.Platform, "darwin"),
    );
  });
});
