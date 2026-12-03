// @effect-diagnostics nodeBuiltinImport:off - the keeper, its socket and the mock app-server are real processes and files.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { isKeptIdleTurnId } from "@t3tools/provider-core/server/ProcessKeeper";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as CodexClient from "effect-codex-app-server/client";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Scope from "effect/Scope";

import * as ServerConfig from "../config.ts";
import { startKeeper } from "./keeperWorker.ts";
import * as ProviderKeeper from "./ProviderKeeper.ts";

const mockAppServerPath = NodePath.join(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../scripts/codex-mock-app-server.ts",
);
const THREAD = "thread-1";
// The adapter keys an instance's one app-server by its derived session id.
const SESSION = "provider-session:provider-instance:codex";

const received = (requestLogPath: string) =>
  NodeFS.readFileSync(requestLogPath, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => (JSON.parse(line) as { readonly method: string }).method);

/** One server: its own keeper connection and a Codex client on an app-server spawned through it. */
const startServer = (input: {
  readonly scope: Scope.Closeable;
  readonly requestLogPath: string;
  readonly texts: Array<string>;
  readonly onText?: (text: string) => Effect.Effect<void>;
  readonly completed?: Deferred.Deferred<string>;
  /** Holds each turn mid-way until SIGUSR2; a background command waits for it regardless. */
  readonly holdsTurns?: boolean;
}) =>
  Effect.gen(function* () {
    const keeper = yield* ProviderKeeper.make().pipe(Scope.provide(input.scope));
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* keeper.processKeeper
      .spawner({ protocol: "codex", fallback: spawner, sessionKey: SESSION, threadId: THREAD })
      .spawn(
        ChildProcess.make(process.execPath, [mockAppServerPath, "app-server"], {
          env: {
            CODEX_MOCK_WAIT_FOR_SIGUSR2: input.holdsTurns === false ? "0" : "1",
            CODEX_MOCK_REQUEST_LOG: input.requestLogPath,
          },
          extendEnv: true,
        }),
      )
      .pipe(Scope.provide(input.scope));
    const context = yield* Layer.build(CodexClient.layerChildProcess(handle)).pipe(
      Scope.provide(input.scope),
    );
    const client = Context.get(context, CodexClient.CodexAppServerClient);
    yield* client.handleServerNotification("item/agentMessage/delta", (payload) => {
      input.texts.push(payload.delta);
      return input.onText?.(payload.delta) ?? Effect.void;
    });
    yield* client.handleServerNotification("turn/completed", (payload) =>
      input.completed === undefined
        ? Effect.void
        : Deferred.succeed(input.completed, payload.turn.status).pipe(Effect.asVoid),
    );
    yield* client.raw.request("initialize", { clientInfo: { name: "t3-test", version: "0" } });
    yield* client.raw.notify("initialized", undefined);
    return { keeper, client, pid: Number(handle.pid) };
  });

const layer = (baseDir: string) =>
  ServerConfig.layerTest(process.cwd(), baseDir).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

describe("ProviderKeeper with Codex", () => {
  it.live("hands a running Codex turn to the next server without restarting the app-server", () => {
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
      const started = (yield* first.client.raw.request("thread/start", {
        config: { "shell_environment_policy.set.T3CODE_THREAD_ID": THREAD },
      })) as { readonly thread: { readonly id: string } };
      const nativeThreadId = started.thread.id;
      const turn = (yield* first.client.raw.request("turn/start", {
        threadId: nativeThreadId,
        input: [{ type: "text", text: "work", text_elements: [] }],
      })) as { readonly turn: { readonly id: string } };
      yield* Deferred.await(turnRunning);

      expect(yield* first.keeper.holdRunningAgents(new Set([THREAD]))).toBe(1);
      // Shutdown still talks to the app-server: that must neither reach it nor wait on it.
      const unsubscribed = yield* Effect.exit(
        first.client.raw.request("thread/unsubscribe", { threadId: nativeThreadId }),
      );
      expect(Exit.isFailure(unsubscribed)).toBe(true);
      yield* Scope.close(firstScope, Exit.void);
      expect(keeper.processes()).toEqual([{ pid: first.pid, held: true }]);

      const nextScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(nextScope, Exit.void));
      const nextTexts: Array<string> = [];
      const completed = yield* Deferred.make<string>();
      const next = yield* startServer({
        scope: nextScope,
        requestLogPath,
        texts: nextTexts,
        completed,
      });
      expect(next.pid).toBe(first.pid);
      const resumed = (yield* next.client.raw.request("thread/resume", {
        threadId: nativeThreadId,
      })) as { readonly thread: { readonly id: string } };
      expect(resumed.thread.id).toBe(nativeThreadId);
      expect(yield* next.keeper.processKeeper.continueInFlightPrompt(nativeThreadId)).toBe(true);
      const joined = (yield* next.client.raw.request("turn/start", {
        threadId: nativeThreadId,
        input: [{ type: "text", text: "Continue", text_elements: [] }],
      })) as { readonly turn: { readonly id: string } };
      expect(joined.turn.id).toBe(turn.turn.id);
      process.kill(next.pid, "SIGUSR2");

      expect(yield* Deferred.await(completed)).toBe("completed");
      expect(firstTexts).toEqual(["before release. "]);
      expect(nextTexts).toEqual(["after release. "]);
      // One app-server saw one handshake and one turn: the turn never restarted.
      expect(received(requestLogPath)).toEqual([
        "initialize",
        "initialized",
        "thread/start",
        "turn/start",
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(layer(baseDir)),
      Effect.provideService(HostProcess.Platform, "darwin"),
    );
  });

  it.live("keeps an idle app-server's background command running for the next server", () => {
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
      const requestLogPath = NodePath.join(baseDir, "requests.ndjson");

      const firstScope = yield* Scope.make();
      const turnEnded = yield* Deferred.make<string>();
      const first = yield* startServer({
        scope: firstScope,
        requestLogPath,
        texts: [],
        completed: turnEnded,
        holdsTurns: false,
      });
      const started = (yield* first.client.raw.request("thread/start", {
        config: { "shell_environment_policy.set.T3CODE_THREAD_ID": THREAD },
      })) as { readonly thread: { readonly id: string } };
      const nativeThreadId = started.thread.id;
      yield* first.client.raw.request("turn/start", {
        threadId: nativeThreadId,
        input: [{ type: "text", text: "background", text_elements: [] }],
      });
      // The turn ended; its command keeps running in the app-server.
      expect(yield* Deferred.await(turnEnded)).toBe("completed");

      expect(yield* first.keeper.holdRunningAgents(new Set())).toBe(0);
      expect(yield* first.keeper.holdRunningAgents(new Set([THREAD]))).toBe(1);
      yield* Scope.close(firstScope, Exit.void);
      expect(keeper.processes()).toEqual([{ pid: first.pid, held: true }]);

      const nextScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(nextScope, Exit.void));
      const next = yield* startServer({
        scope: nextScope,
        requestLogPath,
        texts: [],
        holdsTurns: false,
      });
      expect(next.pid).toBe(first.pid);
      const frames: Array<string> = [];
      const commandEnded = yield* Deferred.make<string>();
      yield* next.client.handleServerNotification("turn/completed", (payload) =>
        Effect.sync(() => frames.push(`turn/completed ${payload.turn.id}`)),
      );
      yield* next.client.handleServerNotification("item/started", (payload) =>
        Effect.sync(() => frames.push(`item/started ${payload.item.type} ${payload.turnId}`)),
      );
      yield* next.client.handleServerNotification("item/completed", (payload) =>
        payload.item.type === "commandExecution"
          ? Deferred.succeed(commandEnded, payload.turnId).pipe(Effect.asVoid)
          : Effect.void,
      );
      yield* next.client.raw.request("thread/resume", { threadId: nativeThreadId });
      expect(yield* next.keeper.processKeeper.continueInFlightPrompt(nativeThreadId)).toBe(true);
      const joined = (yield* next.client.raw.request("turn/start", {
        threadId: nativeThreadId,
        input: [{ type: "text", text: "Continue", text_elements: [] }],
      })) as { readonly turn: { readonly id: string } };
      const keptTurn = joined.turn.id;
      expect(isKeptIdleTurnId(keptTurn)).toBe(true);

      process.kill(next.pid, "SIGUSR2");
      // The command ends under the turn the continuation joined, which already ended.
      expect(yield* Deferred.await(commandEnded)).toBe(keptTurn);
      expect(frames).toEqual([
        `item/started commandExecution ${keptTurn}`,
        `turn/completed ${keptTurn}`,
      ]);
      // Codex never saw the continuation: one handshake and one turn.
      expect(received(requestLogPath)).toEqual([
        "initialize",
        "initialized",
        "thread/start",
        "turn/start",
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(layer(baseDir)),
      Effect.provideService(HostProcess.Platform, "darwin"),
    );
  });

  it.live("is taken over only by a server speaking its protocol", () => {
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
      const scope = yield* Scope.make();
      const turnRunning = yield* Deferred.make<void>();
      const server = yield* startServer({
        scope,
        requestLogPath: NodePath.join(baseDir, "requests.ndjson"),
        texts: [],
        onText: () => Deferred.succeed(turnRunning, undefined),
      });
      const started = (yield* server.client.raw.request("thread/start", {
        config: { "shell_environment_policy.set.T3CODE_THREAD_ID": THREAD },
      })) as { readonly thread: { readonly id: string } };
      yield* server.client.raw.request("turn/start", { threadId: started.thread.id, input: [] });
      yield* Deferred.await(turnRunning);
      expect(yield* server.keeper.holdRunningAgents(new Set([THREAD]))).toBe(1);
      yield* Scope.close(scope, Exit.void);

      // An ACP server asking for the same key starts its own agent; the app-server stays held.
      const acpScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(acpScope, Exit.void));
      const acp = yield* ProviderKeeper.make().pipe(Scope.provide(acpScope));
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const other = yield* acp.processKeeper
        .spawner({ protocol: "acp", fallback: spawner, sessionKey: SESSION, threadId: THREAD })
        .spawn(ChildProcess.make(process.execPath, ["-e", "setTimeout(() => {}, 60000)"]))
        .pipe(Scope.provide(acpScope));
      expect(keeper.processes()).toEqual([
        { pid: server.pid, held: true },
        { pid: Number(other.pid), held: false },
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(layer(baseDir)),
      Effect.provideService(HostProcess.Platform, "darwin"),
    );
  });
});
