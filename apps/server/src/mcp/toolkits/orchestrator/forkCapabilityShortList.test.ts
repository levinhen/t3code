import { assert, it } from "@effect/vitest";
import type { OrchestratorMcpCapabilitiesResult } from "@t3tools/contracts/orchestratorMcp";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { forkCapabilityShortList } from "./forkCapabilityShortList.ts";

type Provider = OrchestratorMcpCapabilitiesResult["providers"][number];

const effort = { id: "effort", values: ["low", "high"], default: "high" };
const tier = { id: "tier", values: ["standard"], default: "standard" };

const provider = (id: string, models: Provider["models"], usable = true): Provider => ({
  providerInstanceId: ProviderInstanceId.make(id),
  driverKind: ProviderDriverKind.make(id),
  displayName: null,
  models,
  omittedModels: 2,
  canRunChildTask: usable,
  canRunCrossProviderChildTask: usable,
  constraints: usable ? [] : ["Provider instance is disabled."],
});

const capabilities = (providers: ReadonlyArray<Provider>): OrchestratorMcpCapabilitiesResult => ({
  parentThreadId: null,
  inheritedProviderInstanceId: ProviderInstanceId.make("claude"),
  inheritedModel: "sonnet",
  runtimeMode: "full-access",
  interactionMode: "default",
  providers,
  features: {
    appOwnedSubagents: true,
    asyncPolling: true,
    cancellation: true,
    batchThreadCreation: true,
    threadManagement: true,
    incrementalThreadRead: true,
    scheduledTasks: true,
    maxBatchThreads: 20,
  },
});

const listing = (result: OrchestratorMcpCapabilitiesResult) =>
  result.providers.map(({ providerInstanceId, models, omittedModels }) => ({
    id: providerInstanceId,
    models: models.map((model) => model.id),
    omitted: omittedModels ?? 0,
  }));

const catalog = capabilities([
  provider("codex", [
    { id: "sol", options: [effort, tier], favorite: true },
    { id: "astra", options: [effort] },
  ]),
  provider("claude", [{ id: "opus", favorite: true }, { id: "sonnet" }, { id: "haiku" }]),
  provider("cursor", [{ id: "grok" }]),
  provider("kiro", [{ id: "default", favorite: true }], false),
]);

it("lists only favorites and the caller's model once the user has favorites", () => {
  assert.deepEqual(listing(forkCapabilityShortList(catalog, {})), [
    { id: "codex", models: ["sol"], omitted: 3 },
    { id: "claude", models: ["opus", "sonnet"], omitted: 3 },
    { id: "cursor", models: [], omitted: 3 },
    { id: "kiro", models: [], omitted: 0 },
  ]);
});

it("keeps search results and lists everything when no usable provider has favorites", () => {
  const searched = listing(forkCapabilityShortList(catalog, { search: "a" }));
  assert.deepEqual(searched[1], { id: "claude", models: ["opus", "sonnet", "haiku"], omitted: 2 });
  const noFavorites = capabilities([
    provider("codex", [{ id: "sol" }, { id: "astra" }]),
    provider("kiro", [{ id: "default", favorite: true }], false),
  ]);
  assert.deepEqual(listing(forkCapabilityShortList(noFavorites, {}))[0], {
    id: "codex",
    models: ["sol", "astra"],
    omitted: 2,
  });
});

it("drops options that offer a single value", () => {
  const codex = forkCapabilityShortList(catalog, {}).providers[0];
  assert.deepEqual(codex?.models, [{ id: "sol", options: [effort], favorite: true }]);
});
