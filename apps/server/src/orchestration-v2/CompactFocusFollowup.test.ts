import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const compactsOnly = ProviderInstanceId.make("codex");
const continues = ProviderInstanceId.make("continues");
const adapterFor = (
  instanceId: ProviderInstanceId,
  continuesAfterFocusedCompaction: boolean,
): ProviderAdapter.ProviderAdapter["Service"] =>
  ({
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    getCapabilities: () =>
      Effect.succeed({
        ...CodexProviderCapabilities,
        turns: { ...CodexProviderCapabilities.turns, continuesAfterFocusedCompaction },
      }),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
    openSession: () => Effect.die("Dispatch alone needs no provider process"),
  }) as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "compact-focus-followup" },
    ProviderAdapterRegistry.layerFromAdapters([
      adapterFor(compactsOnly, false),
      adapterFor(continues, true),
    ]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const send = (
  instanceId: ProviderInstanceId,
  name: string,
  text: string,
  queuedBehind?: string,
) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make(`thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${name}`),
      threadId,
      projectId: ProjectId.make("project:compact-focus"),
      title: name,
      modelSelection: { instanceId, model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const message = (id: string, messageText: string) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`send:${id}`),
        threadId,
        messageId: MessageId.make(`message:${id}`),
        text: messageText,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
    if (queuedBehind !== undefined) yield* message(`${name}:first`, queuedBehind);
    yield* message(name, text);
    const projection = yield* projections.getThreadProjection(threadId);
    return projection.runs.map((run) => ({
      text: projection.messages.find((message) => message.id === run.userMessageId)?.text,
      status: run.status,
    }));
  });

it.layer(layerTest)("/compact <focus>", (it) => {
  it.effect("queues the focus as the next message after the compaction", () =>
    Effect.gen(function* () {
      const runs = yield* send(compactsOnly, "focus", "/compact  keep the API notes ");
      assert.deepEqual(
        runs.map((run) => run.text),
        ["/compact  keep the API notes ", "keep the API notes"],
      );
      assert.notEqual(runs[0]?.status, "queued");
      assert.equal(runs[1]?.status, "queued");
    }),
  );

  it.effect("queues the focus after a compaction that waits behind another run", () =>
    Effect.gen(function* () {
      const runs = yield* send(compactsOnly, "queued", "/compact keep the API notes", "Work");
      assert.deepEqual(
        runs.map((run) => [run.text, run.status === "queued"]),
        [
          ["Work", false],
          ["/compact keep the API notes", true],
          ["keep the API notes", true],
        ],
      );
    }),
  );

  it.effect("sends nothing more for a bare /compact or a provider that continues itself", () =>
    Effect.gen(function* () {
      const bare = yield* send(compactsOnly, "bare", "/compact");
      assert.deepEqual(
        bare.map((run) => run.text),
        ["/compact"],
      );
      const native = yield* send(continues, "native", "/compact keep the API notes");
      assert.deepEqual(
        native.map((run) => run.text),
        ["/compact keep the API notes"],
      );
    }),
  );
});
