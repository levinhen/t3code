import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpSearchSecretsInput } from "@t3tools/contracts/orchestratorMcp";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import { SecretVaultEntryId, type SecretVaultSaveInput } from "@t3tools/contracts/secretVault";
import { SecretProviderKind } from "@t3tools/contracts/settings";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { defineSecretProviderDriver } from "@t3tools/secret-provider-core/server/driver";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { defineSecretProvider } from "@t3tools/secret-provider-core/shared/definition";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SecretRequests from "./SecretRequests.ts";
import * as SecretVault from "./SecretVault.ts";

const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const threadId = ThreadId.make("thread-orchestrator");
const turnItemId = TurnItemId.make("turn-item:secret-request:1");
const projectId = ProjectId.make("project-1");
const decodeSearchInputExit = Schema.decodeUnknownExit(OrchestratorMcpSearchSecretsInput);
const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };
const providerSessionId = ProviderSessionId.make("session-1");
const providerThreadId = ProviderThreadId.make("provider-thread-1");
const runId = RunId.make("run-1");
const rootNodeId = NodeId.make("node-root");
const attemptId = RunAttemptId.make("attempt-1");
const providerTurnId = ProviderTurnId.make("provider-turn-1");

const stubAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("SecretRequests.test does not open provider sessions"),
};

const FAKE_KIND = SecretProviderKind.make("fake");
const vault = SecretProviderId.make("vault");
/** Reads `fake://` references from `values` while unlocked, as a password manager would. */
const fakeVault = () => {
  const state = { unlocked: true, values: new Map([["fake://github/token", "ghp_from_vault"]]) };
  const secretDriver = defineSecretProviderDriver({
    kind: FAKE_KIND,
    definition: defineSecretProvider({
      kind: FAKE_KIND,
      label: "Fake",
      configSchema: Schema.Struct({}),
      isReference: (reference) => reference.startsWith("fake://"),
      referencePlaceholder: "fake://item",
      invalidReferenceMessage: "Use fake://item.",
    }),
    read: (_config, references) =>
      Effect.sync(() =>
        references.map((reference) => (state.unlocked ? state.values.get(reference) : undefined)),
      ),
  });
  return {
    state,
    layer: SecretResolver.layer({
      drivers: [secretDriver],
      secretProviders: Effect.succeed({ [vault]: { kind: FAKE_KIND, label: "Vault", config: {} } }),
    }).pipe(Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
  };
};

const readStoredEntries = (fs: FileSystem.FileSystem, path: Path.Path, secretsDir: string) =>
  Effect.gen(function* () {
    if (!(yield* fs.exists(secretsDir))) return [];
    const entries = yield* fs.readDirectory(secretsDir);
    const out: Array<readonly [string, string]> = [];
    for (const file of entries) {
      if (!file.endsWith(".bin") || file === "secret-request-salt.bin") continue;
      const bytes = yield* fs.readFile(path.join(secretsDir, file));
      out.push([file.slice(0, -".bin".length), new TextDecoder().decode(bytes)]);
    }
    return out;
  });

const withService = <A, E>(
  body: (input: {
    readonly service: SecretRequests.SecretRequests["Service"];
    readonly storedValues: Effect.Effect<ReadonlyArray<string>>;
    readonly storedNames: Effect.Effect<ReadonlyArray<string>>;
    readonly dispatched: Array<OrchestrationV2ServerCommand>;
  }) => Effect.Effect<A, E>,
  options: {
    readonly threadId?: ThreadId;
    readonly delivery?: "file";
    readonly fields?: ReadonlyArray<{
      readonly name: string;
      readonly label: string;
      readonly optional?: boolean;
    }>;
    readonly directory?: string;
    readonly runStatus?: "running" | "completed";
    readonly failedRecords?: number;
    readonly resolver?: Layer.Layer<SecretResolver.SecretResolver>;
    /** A `search_secrets` card, suggesting these tags. */
    readonly vaultTags?: ReadonlyArray<string>;
    readonly vaultSaves?: Array<SecretVaultSaveInput>;
  } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const secretsDir =
      options.directory ?? (yield* fs.makeTempDirectoryScoped({ prefix: "secret-store-test-" }));
    const dispatched: Array<OrchestrationV2ServerCommand> = [];
    let failedRecords = options.failedRecords ?? 0;
    const requestThreadId = options.threadId ?? threadId;

    const layerServerConfig = Layer.effect(
      ServerConfig.ServerConfig,
      Effect.map(ServerConfig.ServerConfig, (config) => ({ ...config, secretsDir })),
    ).pipe(
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "secret-requests-test-" })),
    );

    const layerDb = SqlitePersistence.layerMemory;
    const layerSettings = ServerSettings.layerTest();
    const layerProjection = ProjectionStore.layer.pipe(
      Layer.provide(NodeCrypto.layerDigest),
      Layer.provide(layerDb),
    );
    const layerCore = ProviderReplayHarness.layerWithRegistry(
      { name: "secret-requests" },
      ProviderAdapterRegistry.layerFromAdapters([stubAdapter]),
      { databaseLayer: layerDb, runEffectWorker: false },
    );
    const layerRealThreads = ThreadManagementService.layer.pipe(
      Layer.provideMerge(layerCore),
      Layer.provide(
        LegacyV1ThreadImporter.layer.pipe(Layer.provide(layerCore), Layer.provide(layerDb)),
      ),
      Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDb))),
      Layer.provideMerge(layerSettings),
    );
    const layerThreads = Layer.effect(
      ThreadManagementService.ThreadManagementService,
      Effect.map(ThreadManagementService.ThreadManagementService, (real) =>
        ThreadManagementService.ThreadManagementService.of({
          ...real,
          dispatch: (command) => {
            if (command.type === "secret_request.record" && failedRecords > 0) {
              failedRecords -= 1;
              return Effect.fail(
                new Orchestrator.OrchestratorCommandRejectedError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause: new Error("orchestrator unavailable"),
                }),
              );
            }
            dispatched.push(command);
            return real.dispatch(command);
          },
        }),
      ),
    ).pipe(Layer.provide(layerRealThreads));

    const layerSecretStore = ServerSecretStore.layer.pipe(
      Layer.provide(layerServerConfig),
      Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
    );
    const layerDeps = Layer.mergeAll(
      NodeCrypto.layer,
      NodeServices.layer,
      options.resolver ?? fakeVault().layer,
      Layer.mock(SecretVault.SecretVault)({
        save: (input) =>
          Effect.sync(() => {
            options.vaultSaves?.push(input);
            return {
              id: SecretVaultEntryId.make("sv_saved"),
              key: input.key ?? "GITHUB_TOKEN",
              customKey: input.key != null,
              tags: input.tags,
              createdAt: "2026-11-30T00:00:00.000Z",
              updatedAt: "2026-11-30T00:00:00.000Z",
            };
          }),
        previewKey: (tags) =>
          Effect.succeed(tags.length === 0 ? "SECRET_1" : tags.join("_").toUpperCase()),
      }),
      layerSecretStore,
      layerCore,
      layerProjection,
      layerThreads,
    );
    const layerAll = SecretRequests.layer.pipe(Layer.provideMerge(layerDeps));

    return yield* Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const runStatus = options.runStatus ?? "running";
      yield* projections.apply({
        id: EventId.make("seed:thread"),
        type: "thread.created",
        threadId: requestThreadId,
        occurredAt: now,
        payload: {
          id: requestThreadId,
          projectId,
          title: "Secret request thread",
          providerInstanceId: instanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
          activeProviderThreadId: providerThreadId,
          lineage: {
            rootThreadId: requestThreadId,
            parentThreadId: null,
            relationshipToParent: null,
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
      });
      yield* projections.apply({
        id: EventId.make("seed:provider-session"),
        type: "provider-session.attached",
        threadId: requestThreadId,
        occurredAt: now,
        payload: {
          id: providerSessionId,
          driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: "/repo",
          model: modelSelection.model,
          capabilities: CodexProviderCapabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
      });
      yield* projections.apply({
        id: EventId.make("seed:provider-thread"),
        type: "provider-thread.updated",
        threadId: requestThreadId,
        occurredAt: now,
        payload: {
          id: providerThreadId,
          driver,
          providerInstanceId: instanceId,
          providerSessionId,
          appThreadId: requestThreadId,
          ownerNodeId: null,
          nativeThreadRef: { driver, nativeId: "native-1", strength: "strong" },
          nativeConversationHeadRef: null,
          status: "idle",
          firstRunOrdinal: 1,
          lastRunOrdinal: 1,
          handoffIds: [],
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
        },
      });
      yield* projections.apply({
        id: EventId.make("seed:run"),
        type: "run.created",
        threadId: requestThreadId,
        occurredAt: now,
        payload: {
          id: runId,
          threadId: requestThreadId,
          ordinal: 1,
          providerInstanceId: instanceId,
          modelSelection,
          providerThreadId,
          userMessageId: MessageId.make("message-1"),
          rootNodeId,
          activeAttemptId: attemptId,
          status: runStatus,
          requestedAt: now,
          startedAt: now,
          completedAt: runStatus === "completed" ? now : null,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      yield* projections.apply({
        id: EventId.make("seed:node"),
        type: "node.updated",
        threadId: requestThreadId,
        occurredAt: now,
        payload: {
          id: rootNodeId,
          threadId: requestThreadId,
          runId,
          parentNodeId: null,
          rootNodeId,
          kind: "root_turn",
          status: runStatus,
          countsForRun: true,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: runStatus === "completed" ? now : null,
        },
      });
      yield* projections.apply({
        id: EventId.make("seed:attempt"),
        type: "run-attempt.created",
        threadId: requestThreadId,
        occurredAt: now,
        payload: {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId,
          providerInstanceId: instanceId,
          providerThreadId,
          providerTurnId,
          reason: "initial",
          status: runStatus,
          startedAt: now,
          completedAt: runStatus === "completed" ? now : null,
        },
      });
      yield* projections.apply({
        id: EventId.make("seed:turn"),
        type: "provider-turn.updated",
        threadId: requestThreadId,
        occurredAt: now,
        payload: {
          id: providerTurnId,
          providerThreadId,
          nodeId: rootNodeId,
          runAttemptId: attemptId,
          nativeTurnRef: { driver, nativeId: "turn-1", strength: "strong" },
          ordinal: 1,
          status: runStatus,
          startedAt: now,
          completedAt: runStatus === "completed" ? now : null,
        },
      });
      yield* projections.apply({
        id: EventId.make("seed:secret-request"),
        type: "turn-item.updated",
        threadId: requestThreadId,
        runId,
        nodeId: rootNodeId,
        occurredAt: now,
        payload: {
          id: turnItemId,
          threadId: requestThreadId,
          runId,
          nodeId: rootNodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "waiting",
          title: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "secret_request",
          label: "GitHub token",
          reason: "Used as GH_TOKEN.",
          url: "https://github.com/settings/tokens",
          ...(options.delivery === undefined ? {} : { delivery: options.delivery }),
          ...(options.fields === undefined ? {} : { fields: options.fields }),
          ...(options.vaultTags === undefined ? {} : { vault: { tags: options.vaultTags } }),
          secretStatus: "pending",
        },
      });

      const service = yield* SecretRequests.SecretRequests;
      const storedValues = readStoredEntries(fs, path, secretsDir).pipe(
        Effect.map((entries) => entries.map(([, value]) => value)),
        Effect.orDie,
      );
      const storedNames = readStoredEntries(fs, path, secretsDir).pipe(
        Effect.map((entries) => entries.map(([name]) => name)),
        Effect.orDie,
      );
      return yield* body({ service, storedValues, storedNames, dispatched });
    }).pipe(Effect.provide(layerAll));
  }).pipe(Effect.provide(NodeServices.layer));

const singleFile = (saved: { readonly file: string } | { readonly files: unknown }) =>
  "file" in saved ? saved.file : assert.fail("expected a single file");

const firstSecretRecord = (dispatched: ReadonlyArray<OrchestrationV2ServerCommand>) => {
  const [first] = dispatched;
  if (first?.type !== "secret_request.record") {
    return assert.fail("expected a secret_request.record command");
  }
  return first;
};

it.effect("a saved answer is kept for the agent, and the thread only learns it was saved", () =>
  withService(({ service, storedValues, dispatched }) =>
    Effect.gen(function* () {
      yield* service.answer({
        threadId,
        turnItemId,
        answer: { type: "save", secret: "ghp_secret" },
      });
      assert.equal(dispatched.length, 1);
      const record = firstSecretRecord(dispatched);
      assert.include(record, {
        type: "secret_request.record",
        secretStatus: "saved",
        url: "https://github.com/settings/tokens",
      });
      assert.notInclude(Object.values(record).map(String), "ghp_secret");
      assert.isTrue((yield* storedValues).some((value) => value.includes('"ghp_secret"')));
    }),
  ),
);

it.effect("a secret provider reference is read once and saved like a typed value", () =>
  withService(({ service, storedValues, dispatched }) =>
    Effect.gen(function* () {
      yield* service.answer({
        threadId,
        turnItemId,
        answer: {
          type: "reference",
          reference: { provider: vault, reference: "fake://github/token" },
        },
      });
      assert.include(firstSecretRecord(dispatched), { secretStatus: "saved" });
      assert.notInclude(JSON.stringify(dispatched), "fake://");
      assert.isTrue((yield* storedValues).some((value) => value.includes('"ghp_from_vault"')));
    }),
  ),
);

it.effect(
  "an unreadable reference leaves the request pending, and a retry after unlocking works",
  () => {
    const { state, layer } = fakeVault();
    state.unlocked = false;
    return withService(
      ({ service, storedValues, dispatched }) =>
        Effect.gen(function* () {
          const reference = { provider: vault, reference: "fake://github/token" };
          const locked = yield* service
            .answer({ threadId, turnItemId, answer: { type: "reference", reference } })
            .pipe(Effect.flip);
          assert.equal(locked.reason, "reference_unreadable");
          assert.include(locked.message, '"Vault"');
          assert.deepEqual(dispatched, []);
          assert.deepEqual(yield* storedValues, []);

          state.unlocked = true;
          yield* service.answer({ threadId, turnItemId, answer: { type: "reference", reference } });
          assert.isTrue((yield* storedValues).some((value) => value.includes('"ghp_from_vault"')));
        }),
      { resolver: layer },
    );
  },
);

it.effect(
  "a pasted secret can be read through a reference, and a locked provider writes nothing",
  () => {
    const { state, layer } = fakeVault();
    state.unlocked = false;
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "secret-files-test-" });
      yield* withService(
        ({ service }) =>
          Effect.gen(function* () {
            const input = {
              threadId,
              requestNamespace: "composer",
              requestKey: "key-1",
              reference: { provider: vault, reference: "fake://github/token" },
            };
            const locked = yield* service.savePasted(input).pipe(Effect.flip);
            assert.equal(locked.reason, "reference_unreadable");
            assert.isFalse(yield* fs.exists(`${directory}/files`));

            state.unlocked = true;
            const file = yield* service.savePasted(input);
            assert.equal(yield* fs.readFileString(file), "ghp_from_vault");
          }),
        { directory, resolver: layer },
      );
    }).pipe(Effect.provide(NodeServices.layer));
  },
);

it.effect("declining stores nothing, and a request is answered once", () =>
  withService(({ service, storedValues, dispatched }) =>
    Effect.gen(function* () {
      yield* service.answer({ threadId, turnItemId, answer: { type: "decline" } });
      assert.deepEqual(yield* storedValues, []);
      const late = yield* service
        .answer({ threadId, turnItemId, answer: { type: "save", secret: "ghp_secret" } })
        .pipe(Effect.flip);
      assert.include(late.message, "already answered");
      assert.equal(dispatched.length, 1);
      assert.deepEqual(yield* storedValues, []);
    }),
  ),
);

it.effect("traces a saved answer without ever recording the value", () =>
  Effect.gen(function* () {
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    yield* withService(({ service }) =>
      service.answer({
        threadId,
        turnItemId,
        answer: { type: "save", secret: "ghp_secret" },
      }),
    ).pipe(Effect.withTracer(tracer));
    const recorded = spans.flatMap((span) => [
      span.name,
      ...Array.from(span.attributes.values(), String),
    ]);
    assert.include(recorded, "SecretRequests.answer");
    assert.isFalse(recorded.some((value) => value.includes("ghp_secret")));
  }),
);

it.effect("works in threads with long ids, such as a delegated subagent's", () => {
  const delegatedThreadId = ThreadId.make(
    `thread:delegated-task:command%3Amcp%3A${"a".repeat(36)}%3Adelegate-task%3Arelease-notes-v0.2.0-${"b".repeat(40)}`,
  );
  return withService(
    ({ service, storedNames, storedValues }) =>
      Effect.gen(function* () {
        yield* service.answer({
          threadId: delegatedThreadId,
          turnItemId,
          answer: { type: "save", secret: "ghp_secret" },
        });
        assert.isTrue((yield* storedNames).every((name) => name.length < 100));
        assert.isTrue((yield* storedValues).some((value) => value.includes('"ghp_secret"')));
      }),
    { threadId: delegatedThreadId },
  );
});

it.effect("refuses an answer once the agent that asked has stopped", () =>
  withService(
    ({ service, storedValues, dispatched }) =>
      Effect.gen(function* () {
        const late = yield* service
          .answer({ threadId, turnItemId, answer: { type: "save", secret: "ghp_secret" } })
          .pipe(Effect.flip);
        assert.include(late.message, "has stopped");
        assert.deepEqual(yield* storedValues, []);
        assert.equal(dispatched.length, 0);
      }),
    { runStatus: "completed" },
  ),
);

const SECRET_FILE_TTL_MS = 24 * 60 * 60 * 1000;

it.effect("a file request moves its value to an owner-only file, once", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "secret-files-test-" });
    const file = yield* withService(
      ({ service, storedValues, dispatched }) =>
        Effect.gen(function* () {
          yield* service.answer({
            threadId,
            turnItemId,
            answer: { type: "save", secret: "cf_token'$(id)" },
          });
          assert.include(firstSecretRecord(dispatched), {
            secretStatus: "saved",
            delivery: "file",
          });
          const file = singleFile(yield* service.saveToFile({ threadId, turnItemId }));
          assert.equal(yield* fs.readFileString(file), "cf_token'$(id)");
          assert.deepEqual(yield* storedValues, []);
          if ((yield* HostProcess.Platform) !== "win32") {
            assert.equal((yield* fs.stat(file)).mode & 0o777, 0o600);
            assert.equal((yield* fs.stat(path.dirname(file))).mode & 0o777, 0o700);
          }
          // A retried call gets the same file, and the value is not kept anywhere else.
          assert.equal(singleFile(yield* service.saveToFile({ threadId, turnItemId })), file);
          assert.deepEqual(yield* storedValues, []);
          return file;
        }),
      { delivery: "file", directory },
    );

    const { mtime } = yield* fs.stat(file);
    yield* TestClock.setTime(Option.getOrThrow(mtime).getTime() + SECRET_FILE_TTL_MS);
    yield* withService(() => Effect.void, { directory });
    assert.isTrue(yield* fs.exists(file));
    yield* TestClock.setTime(Option.getOrThrow(mtime).getTime() + SECRET_FILE_TTL_MS + 1);
    yield* withService(() => Effect.void, { directory });
    assert.isFalse(yield* fs.exists(file));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a fields request keeps each value apart and delivers one file per field", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "secret-files-test-" });
    yield* withService(
      ({ service, storedValues, dispatched }) =>
        Effect.gen(function* () {
          const answer = (values: Record<string, string>) =>
            service.answer({ threadId, turnItemId, answer: { type: "save", values } });
          // An older client answers with one secret; a partial answer is just as wrong.
          for (const wrong of [
            service.answer({ threadId, turnItemId, answer: { type: "save", secret: "pw" } }),
            answer({ email: "qa@acme.dev" }),
            answer({ email: "qa@acme.dev", password: "pw", extra: "x" }),
          ]) {
            assert.equal((yield* wrong.pipe(Effect.flip)).reason, "fields_mismatch");
          }
          assert.deepEqual(yield* storedValues, []);
          // A failed record removes every field's value, not just the first.
          const failed = yield* answer({ email: "qa@acme.dev", password: "pw" }).pipe(Effect.flip);
          assert.equal(failed.reason, "record_failed");
          assert.deepEqual(yield* storedValues, []);

          yield* answer({ email: "qa@acme.dev", password: "hunter2" });
          const record = firstSecretRecord(dispatched);
          assert.include(record, { secretStatus: "saved", delivery: "file" });
          assert.deepEqual(record.fields, [
            { name: "email", label: "Email" },
            { name: "password", label: "Password" },
            { name: "host", label: "Host", optional: true },
          ]);
          assert.notInclude(JSON.stringify(dispatched), "hunter2");
          const saved = yield* service.saveToFile({ threadId, turnItemId });
          assert.isTrue("files" in saved);
          const files = "files" in saved ? saved.files : {};
          assert.deepEqual(Object.keys(files), ["email", "password"]);
          assert.equal(yield* fs.readFileString(files.email ?? ""), "qa@acme.dev");
          assert.equal(yield* fs.readFileString(files.password ?? ""), "hunter2");
          assert.deepEqual(yield* storedValues, []);
        }),
      {
        delivery: "file",
        directory,
        failedRecords: 1,
        fields: [
          { name: "email", label: "Email" },
          { name: "password", label: "Password" },
          // Left empty: no value is stored and `files` leaves it out.
          { name: "host", label: "Host", optional: true },
        ],
      },
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a secret the card promised to keep from the agent is never written to a file", () =>
  withService(({ service, storedValues }) =>
    Effect.gen(function* () {
      yield* service.answer({
        threadId,
        turnItemId,
        answer: { type: "save", secret: "ghp_secret" },
      });
      const refused = yield* service.saveToFile({ threadId, turnItemId }).pipe(Effect.flip);
      assert.equal(refused.reason, "not_a_file_request");
      assert.isTrue((yield* storedValues).some((value) => value.includes("ghp_secret")));
    }),
  ),
);

it.effect(
  "a search card answer kept for later is saved to the vault and returned with its key",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "secret-files-test-" });
      const vaultSaves: Array<SecretVaultSaveInput> = [];
      yield* withService(
        ({ service, storedValues, dispatched }) =>
          Effect.gen(function* () {
            yield* service.answer({
              threadId,
              turnItemId,
              answer: {
                type: "vault",
                secret: "ghp_secret",
                key: "GH_TOKEN",
                tags: ["github", "token"],
                keep: true,
              },
            });
            assert.deepEqual(vaultSaves, [
              { value: "ghp_secret", key: "GH_TOKEN", tags: ["github", "token"] },
            ]);
            assert.include(firstSecretRecord(dispatched), { secretStatus: "saved" });
            assert.deepEqual(firstSecretRecord(dispatched).vault, { tags: ["github"] });
            assert.notInclude(JSON.stringify(dispatched), "ghp_secret");
            const saved = yield* service.saveToFile({ threadId, turnItemId });
            assert.isTrue("file" in saved);
            if (!("file" in saved)) return;
            assert.equal(saved.key, "GH_TOKEN");
            assert.deepEqual(saved.tags, ["github", "token"]);
            assert.equal(yield* fs.readFileString(saved.file), "ghp_secret");
            assert.deepEqual(yield* storedValues, []);
          }),
        { delivery: "file", directory, vaultTags: ["github"], vaultSaves },
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "a search card answer used once, or from an older client, is not saved to the vault",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const vaultSaves: Array<SecretVaultSaveInput> = [];
      for (const answer of [
        { type: "vault" as const, secret: "482916", tags: ["pixel", "pin"], keep: false },
        { type: "save" as const, secret: "482916" },
      ]) {
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "secret-files-test-" });
        yield* withService(
          ({ service }) =>
            Effect.gen(function* () {
              yield* service.answer({ threadId, turnItemId, answer });
              const saved = yield* service.saveToFile({ threadId, turnItemId });
              if (!("file" in saved)) return assert.fail("expected a single file");
              assert.equal(yield* fs.readFileString(saved.file), "482916");
              // The key comes from the tags the card ended with, as a saved one would.
              assert.equal(saved.key, "PIXEL_PIN");
              assert.deepEqual(saved.tags, ["pixel", "pin"]);
            }),
          { delivery: "file", directory, vaultTags: ["pixel", "pin"], vaultSaves },
        );
      }
      assert.deepEqual(vaultSaves, []);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a vault answer to a card that did not search is refused", () =>
  withService(({ service, storedValues }) =>
    Effect.gen(function* () {
      const refused = yield* service
        .answer({
          threadId,
          turnItemId,
          answer: { type: "vault", secret: "ghp_secret", tags: [], keep: true },
        })
        .pipe(Effect.flip);
      assert.equal(refused._tag === "SecretRequestError" ? refused.reason : "", "fields_mismatch");
      assert.deepEqual(yield* storedValues, []);
    }),
  ),
);

it.effect("a found secret is written to this thread's owner-only file, replaced on each find", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "secret-files-test-" });
    yield* withService(
      ({ service }) =>
        Effect.gen(function* () {
          const first = yield* service.deliverFound({
            threadId,
            entryId: "sv_cloudflare",
            value: "cf-old",
          });
          const again = yield* service.deliverFound({
            threadId,
            entryId: "sv_cloudflare",
            value: "cf-new",
          });
          assert.equal(again, first);
          assert.equal(yield* fs.readFileString(first), "cf-new");
          assert.equal(path.dirname(first), path.join(directory, "files"));
          if ((yield* HostProcess.Platform) !== "win32") {
            assert.equal((yield* fs.stat(first)).mode & 0o777, 0o600);
          }
          const otherThread = yield* service.deliverFound({
            threadId: ThreadId.make("thread-other"),
            entryId: "sv_cloudflare",
            value: "cf-new",
          });
          assert.notEqual(otherThread, first);
        }),
      { directory },
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it("search_secrets refuses an empty query", () => {
  assert.isTrue(Exit.isFailure(decodeSearchInputExit({ query: " ", reason: "Deploys." })));
  assert.isTrue(
    Exit.isSuccess(decodeSearchInputExit({ query: "cloudflare token", reason: "Deploys." })),
  );
});
