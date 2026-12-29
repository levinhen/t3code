// oxlint-disable effecttsgo/node-builtin-import -- the launcher is a real file and the mock app-server a real process.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { expect } from "@effect/vitest";
import { ProviderSessionId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderThread, OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { CodexSettings } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProcessKeeper from "@t3tools/provider-core/server/ProcessKeeper";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as Digest from "effect/crypto/Digest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import { ServerConfig } from "../../src/config.ts";
import * as CodexAdapter from "../../src/orchestration-v2/Adapters/CodexAdapter.ts";
import * as CodexAdapterSupport from "../../src/orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as PortScanner from "../../src/preview/PortScanner.ts";
import * as ProviderKeeper from "../../src/providerKeeper/ProviderKeeper.ts";
import * as ServerSettings from "../../src/serverSettings.ts";
import * as CodexSampleUsage from "../../src/usage/CodexSampleUsage.ts";
import { dieOnErrors, type HotSwapDriver, readRequestLog } from "./HotSwapHarness.ts";

const mockAppServerPath = NodePath.join(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../scripts/codex-mock-app-server.ts",
);
const THREAD = ThreadId.make("thread:codex-hot-swap");
const EARLIER_RUN = RunId.make("run:0");
const RUN_1 = RunId.make("run:1");
const RUN_2 = RunId.make("run:2");
const CONTINUATION = "Note: the T3 server restarted. Continue where you left off.";

/**
 * `idle, background command`: the turn ended while a command it started runs on.
 * `turn running, earlier command`: such a command still runs while the next turn does.
 */
export type CodexHotSwapState =
  | "turn running"
  | "turn running, earlier command"
  | "idle, background command";

type CommandItem = Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }>;

const decodeCodexSettings = Schema.decodeSync(CodexSettings);

const requestLog = (baseDir: string) => NodePath.join(baseDir, "codex-requests.ndjson");

/** The adapter runs `binaryPath` itself, so the mock and its settings go behind a launcher. */
const writeLauncher = (baseDir: string, state: CodexHotSwapState) => {
  const launcher = NodePath.join(baseDir, "codex");
  NodeFS.writeFileSync(
    launcher,
    [
      "#!/bin/sh",
      `export CODEX_MOCK_REQUEST_LOG=${JSON.stringify(requestLog(baseDir))}`,
      `export CODEX_MOCK_WAIT_FOR_SIGUSR2=${state === "turn running" ? "1" : "0"}`,
      `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(mockAppServerPath)} "$@"`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return launcher;
};

/** The provider thread the first server started, by test directory. */
const providerThreads = new Map<string, OrchestrationV2ProviderThread>();
/** The command row recovery hands the next server, by test directory. */
const cutOffCommands = new Map<string, CommandItem>();

export const codexHotSwapDriver: HotSwapDriver<CodexHotSwapState> = {
  nativeSessionId: (baseDir) => providerThreads.get(baseDir)!.nativeThreadRef!.nativeId!,
  threadId: THREAD,
  received: (baseDir) => {
    const methods = readRequestLog<{ readonly method: string }>(requestLog(baseDir)).map(
      (entry) => entry.method,
    );
    return {
      prompts: methods.filter((method) => method === "turn/start").length,
      cancels: methods.filter((method) => method === "turn/interrupt").length,
    };
  },
  start: ({ scope, baseDir, state }) =>
    Effect.gen(function* () {
      const keeper = yield* ProviderKeeper.make().pipe(Scope.provide(scope));
      const withKeeper = Effect.provideService(ProcessKeeper.ProcessKeeper, keeper.processKeeper);
      const serverConfig = yield* ServerConfig;
      const clientFactory = yield* CodexAdapterSupport.CodexAppServerClientFactory.pipe(
        Effect.provide(
          CodexAdapterSupport.layerAppServerClientFactory.pipe(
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
      const storedThread = providerThreads.get(baseDir);
      const host = Layer.mergeAll(TestProviderHost.layer(), ServerSettings.layerTest());
      const wake = yield* Deferred.make<ProviderContinuationRequests.ProviderContinuationRequest>();
      const adapter = yield* CodexAdapter.makeCodexAdapter({
        instanceId: CodexAdapterSupport.CODEX_DEFAULT_INSTANCE_ID,
        settings: decodeCodexSettings({
          binaryPath:
            storedThread === undefined
              ? writeLauncher(baseDir, state)
              : NodePath.join(baseDir, "codex"),
        }),
        environment: {},
        clientFactory,
        digest: yield* Digest.Digest,
        fileSystem: yield* FileSystem.FileSystem,
        idAllocator: yield* IdAllocator.IdAllocatorV2.pipe(Effect.provide(IdAllocator.layer)),
        serverConfig,
        sampleUsage: yield* CodexSampleUsage.CodexSampleUsage.pipe(
          Effect.provide(CodexSampleUsage.layer),
        ),
        continuationRequests: {
          offer: (request) => Deferred.succeed(wake, request).pipe(Effect.asVoid),
        },
      }).pipe(withKeeper, Effect.provide(host));
      const harness = yield* AdapterHarness.open(adapter, {
        threadId: THREAD,
        providerSessionId: ProviderSessionId.make("provider-session:codex-hot-swap"),
        modelSelection: {
          instanceId: CodexAdapterSupport.CODEX_DEFAULT_INSTANCE_ID,
          model: "gpt-mock",
        },
        runtimeMode: "full-access",
        cwd: baseDir,
      }).pipe(withKeeper, Effect.provide(host), Scope.provide(scope));
      // The next server loads the provider thread recovery stored, as a restart does.
      const thread = yield* harness
        .ensureThread(
          storedThread === undefined
            ? {}
            : { resume: { providerThread: storedThread, restartContinuationRunId: RUN_2 } },
        )
        .pipe(withKeeper, Scope.provide(scope));
      const startSourceRun = (text: string, runId = RUN_1) =>
        thread.startTurn(text, { runId }).pipe(
          withKeeper,
          Effect.tap(() =>
            Effect.sync(() => providerThreads.set(baseDir, thread.currentProviderThread())),
          ),
        );
      let joined: AdapterHarness.TurnHandle | undefined;
      const continueRun = (options: AdapterHarness.StartTurnOptions = {}) =>
        thread
          .startTurn(CONTINUATION, {
            runId: RUN_2,
            restartContinuationOfRunId: RUN_1,
            continueInFlight: true,
            ...options,
          })
          .pipe(
            withKeeper,
            Effect.tap((turn) => Effect.sync(() => (joined = turn))),
          );
      const joinedCompleted = Effect.suspend(() => joined!.awaitTerminal()).pipe(
        Effect.map((terminal) => {
          expect(terminal.status).toBe("completed");
        }),
      );
      const turnOutput = harness.awaitMatchingEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "assistant_message" &&
          event.turnItem.text.includes("before release"),
        "turn output before release",
      );
      const turnEnded = joinedCompleted.pipe(
        Effect.andThen(
          Effect.sync(() => expect(harness.assistantText()).toContain("after release.")),
        ),
      );
      const commandWoke = Effect.gen(function* () {
        yield* harness.awaitMatchingEvent(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "command_execution" &&
            event.turnItem.status === "completed",
          "command completed",
        );
        const offered = yield* Deferred.await(wake);
        expect(offered.threadId).toBe(THREAD);
        expect(offered.notification).toBeDefined();
      });
      switch (state) {
        case "turn running":
          return {
            keeper,
            enterState: startSourceRun("work").pipe(Effect.andThen(turnOutput)),
            continueRun: continueRun(),
            workEnded: turnEnded,
          };
        case "turn running, earlier command":
          return {
            keeper,
            enterState: startSourceRun("background", EARLIER_RUN).pipe(
              Effect.flatMap((turn) => turn.awaitTerminal()),
              Effect.andThen(startSourceRun("hold")),
              Effect.andThen(turnOutput),
            ),
            continueRun: continueRun(),
            workEnded: turnEnded.pipe(
              Effect.andThen(
                Effect.sync(() => {
                  const [request] = readRequestLog<{ readonly pid: number }>(requestLog(baseDir));
                  process.kill(request!.pid, "SIGUSR2");
                }),
              ),
              Effect.andThen(commandWoke),
            ),
          };
        case "idle, background command":
          return {
            keeper,
            enterState: startSourceRun("background").pipe(
              Effect.tap((turn) => turn.awaitTerminal()),
              Effect.andThen(
                Effect.sync(() => {
                  const command = harness
                    .turnItems()
                    .find((item): item is CommandItem => item.type === "command_execution");
                  expect(command?.status).toBe("running");
                  // Recovery marks the command it cut off as cancelled and hands it on.
                  if (command?.completionWake === "always") {
                    cutOffCommands.set(baseDir, { ...command, status: "cancelled" });
                  }
                }),
              ),
            ),
            continueRun: Effect.suspend(() => {
              const command = cutOffCommands.get(baseDir);
              return continueRun(command === undefined ? {} : { awaitedCommands: [command] });
            }),
            // The joined turn ends at once; the command's end then wakes the thread, as unswapped.
            workEnded: joinedCompleted.pipe(Effect.andThen(commandWoke)),
          };
      }
    }).pipe(Effect.map(dieOnErrors), Effect.orDie),
};
