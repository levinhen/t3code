// oxlint-disable effecttsgo/node-builtin-import -- the keeper, its socket and the mock agents are real processes and files.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect } from "@effect/vitest";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import * as ServerConfig from "../../src/config.ts";
import { makeRestartLogRecorder } from "../../src/observability/RestartLog.testkit.ts";
import { startKeeper } from "../../src/providerKeeper/keeperWorker.ts";
import * as ProviderKeeper from "../../src/providerKeeper/ProviderKeeper.ts";

/**
 * What a hot swap must do with an agent in a given state: `joins` keeps the process and joins its
 * work to the next server's restart continuation; `cold` stops it with the old server, so recovery
 * restarts the work.
 */
export type HotSwapOutcome = "joins" | "cold";

/** One server's view of the agent, through the real adapter and its own keeper connection. */
export interface HotSwapServer {
  readonly keeper: ProviderKeeper.ProviderKeeperShape;
  /** First server: starts the source run and resolves once the agent is in the row's state. */
  readonly enterState: Effect.Effect<void>;
  /** Next server: starts the restart continuation with the fields recovery gives this state. */
  readonly continueRun: Effect.Effect<void>;
  /** Next server, after the agent is released: resolves once it saw the state's work end. */
  readonly workEnded: Effect.Effect<void>;
}

/** A row fails on any error, so a driver hands its adapter's errors on as defects. */
export const dieOnErrors = <E1, E2, E3>(server: {
  readonly keeper: ProviderKeeper.ProviderKeeperShape;
  readonly enterState: Effect.Effect<unknown, E1>;
  readonly continueRun: Effect.Effect<unknown, E2>;
  readonly workEnded: Effect.Effect<unknown, E3>;
}): HotSwapServer => ({
  keeper: server.keeper,
  enterState: Effect.orDie(Effect.asVoid(server.enterState)),
  continueRun: Effect.orDie(Effect.asVoid(server.continueRun)),
  workEnded: Effect.orDie(Effect.asVoid(server.workEnded)),
});

export interface HotSwapDriver<State extends string> {
  /** The native session a successor asks the keeper to join, once the first server started it. */
  readonly nativeSessionId: (baseDir: string) => string;
  readonly threadId: string;
  readonly start: (input: {
    readonly scope: Scope.Closeable;
    readonly baseDir: string;
    readonly state: State;
  }) => Effect.Effect<HotSwapServer, never, HotSwapServices>;
  /** What the mock agent processes received, from their request log. */
  readonly received: (baseDir: string) => {
    readonly prompts: number;
    /** Cancels of the running work (ACP `session/cancel`, Claude `interrupt`, Codex `turn/interrupt`). */
    readonly cancels: number;
  };
}

const layer = (baseDir: string) =>
  ServerConfig.layerTest(process.cwd(), baseDir).pipe(
    Layer.provideMerge(
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, McpProviderSessions.layer),
    ),
  );

export type HotSwapServices = Layer.Success<ReturnType<typeof layer>> | Scope.Scope;

export const readRequestLog = <Entry>(path: string): ReadonlyArray<Entry> =>
  NodeFS.existsSync(path)
    ? NodeFS.readFileSync(path, "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Entry)
    : [];

/**
 * Swaps the server under an agent the way an install does and checks the row's outcome: the old
 * server holds the agent only when it may, and a held agent's work ends under the next server
 * without a second prompt, a cancel, or a second process.
 */
export const runHotSwap = <State extends string>(input: {
  readonly driver: HotSwapDriver<State>;
  readonly state: State;
  readonly expect: HotSwapOutcome;
  /** False when the next server does not continue the thread. */
  readonly continued?: boolean;
}) => {
  const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "hot-swap-"));
  const { driver, state } = input;
  const log = makeRestartLogRecorder();
  return Effect.gen(function* () {
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
    );
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const socketPath = ProviderKeeper.keeperSocketPath(stateDir);
    NodeFS.mkdirSync(NodePath.dirname(socketPath), { recursive: true });
    const exited = yield* Deferred.make<number>();
    const keeper = yield* Effect.promise(() =>
      startKeeper(socketPath, {
        onProcessExit: (pid) => Deferred.doneUnsafe(exited, Exit.succeed(pid)),
      }),
    );
    yield* Effect.addFinalizer(() => Effect.sync(() => keeper.close()));

    const firstScope = yield* Scope.make();
    const first = yield* driver.start({ scope: firstScope, baseDir, state });
    yield* first.enterState;
    const [agent] = keeper.processes();
    expect(agent).toBeDefined();
    const continued = new Set(input.continued === false ? [] : [driver.threadId]);
    expect(yield* first.keeper.holdRunningAgents(continued)).toBe(input.expect === "joins" ? 1 : 0);
    const handover = { event: "handover", threadId: driver.threadId };
    expect(log.entries).toEqual(
      input.continued === false
        ? []
        : input.expect === "joins"
          ? [{ ...handover, outcome: "held" }]
          : [{ ...handover, outcome: "cold", reason: "idle" }],
    );
    yield* Scope.close(firstScope, Exit.void);
    if (input.expect === "cold") {
      expect(yield* Deferred.await(exited)).toBe(agent!.pid);
      return;
    }
    expect(keeper.processes()).toEqual([{ pid: agent!.pid, held: true }]);
    const beforeSwap = driver.received(baseDir);

    const nextScope = yield* Scope.make();
    yield* Effect.addFinalizer(() => Scope.close(nextScope, Exit.void));
    const next = yield* driver.start({ scope: nextScope, baseDir, state });
    const joined = yield* next.keeper.processKeeper.watchJoin!(driver.nativeSessionId(baseDir));
    yield* next.continueRun;
    expect(yield* joined).toBe(true);
    expect(keeper.processes()).toEqual([{ pid: agent!.pid, held: false }]);
    process.kill(agent!.pid, "SIGUSR2");
    yield* next.workEnded;
    // One process saw no other prompt: the continuation never reached the agent, and nothing was cancelled.
    expect(keeper.processes()).toEqual([{ pid: agent!.pid, held: false }]);
    expect(driver.received(baseDir)).toEqual(beforeSwap);
  }).pipe(
    Effect.scoped,
    log.provide,
    Effect.provide(layer(baseDir)),
    Effect.provideService(HostProcess.Platform, "darwin"),
  );
};
