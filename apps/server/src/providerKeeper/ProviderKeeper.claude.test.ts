// oxlint-disable effecttsgo/node-builtin-import -- the keeper, its socket and the mock CLI are real processes and files.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { RunAttemptId, RunId } from "@t3tools/contracts/baseSchemas";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Scope from "effect/Scope";

import {
  CLAUDE_NATIVE_SESSION_ID as NATIVE_SESSION_ID,
  CLAUDE_THREAD as THREAD,
  makeClaudeTurnInput as makeTurnInput,
  startClaudeServer as startServer,
} from "../../testkit/hotSwap/ClaudeHotSwapDriver.ts";
import { readRequestLog } from "../../testkit/hotSwap/HotSwapHarness.ts";
import * as ServerConfig from "../config.ts";
import { makeRestartLogRecorder } from "../observability/RestartLog.testkit.ts";
import { startKeeper } from "./keeperWorker.ts";
import * as ProviderKeeper from "./ProviderKeeper.ts";

// Held agents in each state, per provider, are covered by HotSwapMatrix.test.ts.

const received = (requestLogPath: string) =>
  readRequestLog<{ readonly pid: number; readonly method: string }>(requestLogPath);

const layer = (baseDir: string) =>
  ServerConfig.layerTest(process.cwd(), baseDir).pipe(
    Layer.provideMerge(
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, McpProviderSessions.layer),
    ),
  );

describe("ProviderKeeper with Claude", () => {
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
      yield* first.startTurn(
        makeTurnInput({
          runId: RunId.make("run:1"),
          attemptId: RunAttemptId.make("attempt:1"),
          providerTurnOrdinal: 1,
          text: "work",
          cwd: baseDir,
        }),
      );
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
      yield* next.startTurn(
        makeTurnInput({
          runId: RunId.make("run:2"),
          attemptId: RunAttemptId.make("attempt:2"),
          providerTurnOrdinal: 2,
          text: "Continue where you left off.",
          cwd: baseDir,
          restartContinuationOfRunId: RunId.make("run:1"),
          continueInFlight: true,
        }),
      );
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
    const log = makeRestartLogRecorder();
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
      yield* first.startTurn(
        makeTurnInput({
          runId: RunId.make("run:1"),
          attemptId: RunAttemptId.make("attempt:1"),
          providerTurnOrdinal: 1,
          text: "work",
          cwd: baseDir,
        }),
      );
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
      yield* next.startTurn(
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
      );
      expect(keeper.processes().some((proc) => proc.pid === cli!.pid)).toBe(false);
      yield* Deferred.await(nextRunning);
      const pids = new Set(received(requestLogPath).map((entry) => entry.pid));
      expect(pids.size).toBe(2);
      expect(log.entries).toEqual([
        { event: "handover", threadId: THREAD, outcome: "held" },
        {
          event: "takeover-refused",
          protocol: "claude",
          threadId: THREAD,
          reason: "launch-changed",
        },
      ]);
    }).pipe(
      log.provide,
      Effect.scoped,
      Effect.provide(layer(baseDir)),
      Effect.provideService(HostProcess.Platform, "darwin"),
    );
  });
});
