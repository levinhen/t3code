// oxlint-disable effecttsgo/node-builtin-import -- the mock agent is a real process.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { expect } from "@effect/vitest";
import { ProviderSessionId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import type { AcpAdapterRuntimeInput } from "@t3tools/provider-acp/server/adapter";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import { makeAcpRegistryAdapter } from "@t3tools/provider-acp-registry/testing";
import { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProcessKeeper from "@t3tools/provider-core/server/ProcessKeeper";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import { makeAntigravityAdapter } from "../../src/orchestration-v2/Adapters/AntigravityAdapter.ts";
import { makeAntigravityAcpRuntime } from "../../src/provider/acp/AntigravityAcpSupport.ts";
import { buildAntigravityAcpSpawnInput } from "../../src/provider/antigravityAuthSupport.ts";
import * as ProviderKeeper from "../../src/providerKeeper/ProviderKeeper.ts";
import {
  dieOnErrors,
  type HotSwapDriver,
  type HotSwapServices,
  readRequestLog,
} from "./HotSwapHarness.ts";

const mockAgentPath = NodePath.join(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../scripts/acp-mock-agent.ts",
);
const RUN_1 = RunId.make("run:1");
// The mock agent names its one session this.
const NATIVE_SESSION_ID = "mock-session-1";
const CONTINUATION = "Note: the T3 server restarted. Continue where you left off.";

/** `idle, command running`: the prompt ended while a command it started runs on. */
export type AcpHotSwapState = "turn running" | "idle, command running";

type CommandItem = Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }>;

const registrySettings = Schema.decodeSync(AcpRegistrySettings)({
  agentId: "mock-agent",
  authMethodId: "test",
});

const requestLog = (baseDir: string) => NodePath.join(baseDir, "acp-requests.ndjson");

type Runtime = AcpSessionRuntime.AcpSessionRuntime["Service"];

interface AcpProvider {
  readonly name: string;
  readonly model: string;
  readonly env?: Record<string, string>;
  /** The provider's real adapter, on runtimes that spawn `spawn`. */
  readonly makeAdapter: (input: {
    readonly spawn: AcpSessionRuntime.AcpSessionRuntimeOptions["spawn"];
    /** Puts the runtime under the keeper and reports when each prompt returns. */
    readonly wrap: <E, R>(
      runtime: Effect.Effect<Runtime, E, R>,
    ) => Effect.Effect<Runtime, E, Exclude<R, ProcessKeeper.ProcessKeeper>>;
  }) => Effect.Effect<
    ProviderAdapter.ProviderAdapter["Service"],
    never,
    | HotSwapServices
    | IdAllocator.IdAllocatorV2
    | Layer.Success<ReturnType<typeof TestProviderHost.layer>>
  >;
}

const makeAcpHotSwapDriver = (provider: AcpProvider): HotSwapDriver<AcpHotSwapState> => {
  const instanceId = ProviderInstanceId.make(`${provider.name}-hot-swap`);
  const threadId = ThreadId.make(`thread:${provider.name}-hot-swap`);
  /** Test directories whose first server already opened the agent's session. */
  const opened = new Set<string>();
  /** The command row recovery hands the next server, by test directory. */
  const cutOffCommands = new Map<string, CommandItem>();
  return {
    nativeSessionId: () => NATIVE_SESSION_ID,
    threadId,
    received: (baseDir) => {
      const methods = readRequestLog<{ readonly method?: string }>(requestLog(baseDir)).map(
        (entry) => entry.method,
      );
      return {
        prompts: methods.filter((method) => method === "session/prompt").length,
        cancels: methods.filter((method) => method === "session/cancel").length,
      };
    },
    start: ({ scope, baseDir, state }) =>
      Effect.gen(function* () {
        const keeper = yield* ProviderKeeper.make().pipe(Scope.provide(scope));
        const withKeeper = Effect.provideService(ProcessKeeper.ProcessKeeper, keeper.processKeeper);
        const promptReturned = yield* Deferred.make<void>();
        const adapter = yield* provider
          .makeAdapter({
            spawn: {
              command: process.execPath,
              args: [mockAgentPath],
              cwd: baseDir,
              env: {
                ...provider.env,
                T3_ACP_SESSION_LIFECYCLE: "1",
                T3_ACP_REQUEST_LOG_PATH: requestLog(baseDir),
                ...(state === "turn running"
                  ? { T3_ACP_PROMPT_WAIT_FOR_SIGUSR2: "1" }
                  : { T3_ACP_COMMAND_OUTLIVES_PROMPT: "1" }),
              },
            },
            wrap: (runtime) =>
              runtime.pipe(
                withKeeper,
                Effect.map((made) => ({
                  ...made,
                  prompt: (...args: Parameters<typeof made.prompt>) =>
                    made
                      .prompt(...args)
                      .pipe(Effect.tap(() => Deferred.succeed(promptReturned, undefined))),
                })),
              ),
          })
          .pipe(
            Effect.provide(Layer.mergeAll(TestProviderHost.layer(), IdAllocator.layer)),
            Scope.provide(scope),
          );
        const harness = yield* AdapterHarness.open(adapter, {
          threadId,
          providerSessionId: ProviderSessionId.make(`provider-session:${provider.name}-hot-swap`),
          modelSelection: { instanceId, model: provider.model },
          runtimeMode: "full-access",
          cwd: baseDir,
          // The next server reopens the session recovery stored, as a restart does.
          ...(opened.has(baseDir) ? { initialNativeThreadId: NATIVE_SESSION_ID } : {}),
        }).pipe(withKeeper, Scope.provide(scope));
        opened.add(baseDir);
        const thread = yield* harness.ensureThread().pipe(withKeeper, Scope.provide(scope));
        let joined: AdapterHarness.TurnHandle | undefined;
        const continueRun = (options: AdapterHarness.StartTurnOptions = {}) =>
          thread
            .startTurn(CONTINUATION, {
              runId: RunId.make("run:2"),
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
        switch (state) {
          case "turn running":
            return {
              keeper,
              enterState: thread
                .startTurn("work", { runId: RUN_1 })
                .pipe(
                  withKeeper,
                  Effect.andThen(
                    harness.awaitMatchingEvent(
                      (event) =>
                        event.type === "message.updated" &&
                        event.message.text.includes("before release"),
                      "turn output before release",
                    ),
                  ),
                ),
              continueRun: continueRun(),
              workEnded: joinedCompleted.pipe(
                Effect.andThen(
                  Effect.sync(() => expect(harness.assistantText()).toContain("after release.")),
                ),
              ),
            };
          case "idle, command running":
            return {
              keeper,
              enterState: thread.startTurn("build", { runId: RUN_1 }).pipe(
                withKeeper,
                Effect.andThen(Deferred.await(promptReturned)),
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
              // The joined turn keeps the command and stays Working until it ends.
              workEnded: joinedCompleted.pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    expect(
                      harness
                        .turnItems()
                        .some(
                          (item) =>
                            item.type === "command_execution" && item.status === "completed",
                        ),
                    ).toBe(true);
                    expect(harness.assistantText()).toContain("the command finished.");
                  }),
                ),
              ),
            };
        }
      }).pipe(Effect.map(dieOnErrors), Effect.orDie),
  };
};

/** Holds an idle agent too (`handOffIdle`): agy keeps running commands after its prompt ends. */
export const antigravityHotSwapDriver = makeAcpHotSwapDriver({
  name: "antigravity",
  model: "gemini-test-low",
  env: { T3_ACP_ANTIGRAVITY: "1" },
  makeAdapter: ({ spawn, wrap }) =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const random = yield* SecureRandom.SecureRandom;
      const profileDirectory = NodePath.join(spawn.cwd!, "antigravity-profile");
      return yield* makeAntigravityAdapter({
        instanceId: ProviderInstanceId.make("antigravity-hot-swap"),
        selfInvocation: yield* resolveSelfInvocation(),
        withProcess: (_stop, task) => task,
        defaultModel: Effect.undefined,
        // The server always supplies these; the adapter follows agy's work state only with them.
        continuationRequests: { offer: () => Effect.void },
        profileDirectory,
        makeRuntime: ({ profileMcpLogFile, ...input }) => {
          // The keeper compares launch arguments, so the mock gets the ones agy gets.
          const { args } = buildAntigravityAcpSpawnInput({
            installation: { executablePath: spawn.command },
            profile: {
              platform: "darwin",
              geminiHome: profileDirectory,
              acpDirectory: NodePath.join(profileDirectory, "antigravity-acp"),
              tokenPath: NodePath.join(profileDirectory, "token"),
              browserCommand: "true",
            },
            cwd: input.cwd,
            logFile: profileMcpLogFile,
          });
          return wrap(
            makeAntigravityAcpRuntime({
              ...input,
              childProcessSpawner,
              spawn: { ...spawn, args: [...spawn.args, ...args] },
            }).pipe(Effect.provideService(SecureRandom.SecureRandom, random)),
          );
        },
      });
    }),
});

/** Every other ACP agent, through the ACP Registry adapter's generic flavor. */
export const acpRegistryHotSwapDriver = makeAcpHotSwapDriver({
  name: "acp-registry",
  model: "default",
  makeAdapter: ({ spawn, wrap }) =>
    Effect.gen(function* () {
      const catalog = AcpRegistrySupport.layerFromHost.pipe(
        Layer.provide(
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make(() => Effect.die("the hot swap matrix reads no registry catalog")),
          ),
        ),
      );
      const random = yield* SecureRandom.SecureRandom;
      return yield* makeAcpRegistryAdapter({
        instanceId: ProviderInstanceId.make("acp-registry-hot-swap"),
        settings: registrySettings,
        environment: {},
        selfInvocation: yield* resolveSelfInvocation(),
        // No continuation requests: with them the adapter waits two minutes on the reply this
        // mock leaves open before it ends a turn, hot swap or not.
        makeRuntime: (input: AcpAdapterRuntimeInput) =>
          wrap(
            AcpSessionRuntime.make({
              ...input,
              spawn,
              authMethodId: "test",
              ...(input.resumeSessionId === undefined ? {} : { resumeMethod: "resume" as const }),
            }).pipe(Effect.provideService(SecureRandom.SecureRandom, random)),
          ),
      }).pipe(Effect.provide(catalog));
    }),
});
