import type { AgentLibraryPlugin } from "@t3tools/contracts/agentLibrary";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ProviderPlugins } from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";
import type * as CodexSchema from "effect-codex-app-server/schema";

import type { makeCodexAppServerHelper } from "./CodexProvider.ts";
import { ProviderDriverError } from "./Errors.ts";

type CodexHelper = Effect.Success<ReturnType<typeof makeCodexAppServerHelper>>;
type CodexLaunch = Parameters<CodexHelper["withClient"]>[0];

const DRIVER = ProviderDriverKind.make("codex");
// The installed list asks OpenAI for the account's remote plugins.
const PLUGINS_TIMEOUT = "20 seconds";
// Marketplaces Codex itself ships, as opposed to ones it fetches.
const BUNDLED_MARKETPLACES = new Set(["openai-bundled", "openai-primary-runtime"]);

export function codexInstalledPlugins(
  response: CodexSchema.V2PluginInstalledResponse,
): ReadonlyArray<Omit<AgentLibraryPlugin, "skills">> {
  return response.marketplaces.flatMap((marketplace) =>
    marketplace.plugins.flatMap((plugin) => {
      if (!plugin.installed) return [];
      const description = plugin.interface?.shortDescription?.trim();
      const version = plugin.localVersion ?? plugin.version;
      const origin =
        BUNDLED_MARKETPLACES.has(marketplace.name) ||
        plugin.installPolicy === "INSTALLED_BY_DEFAULT"
          ? "builtIn"
          : plugin.interface?.developerName?.trim() === "OpenAI"
            ? "official"
            : undefined;
      return [
        {
          id: plugin.id,
          name: plugin.interface?.displayName?.trim() || plugin.name,
          ...(description ? { description } : {}),
          ...(version ? { version } : {}),
          ...(origin ? { origin } : {}),
          enabled: plugin.enabled,
        },
      ];
    }),
  );
}

/** Codex alone knows the plugins an account installed remotely, so ask its app-server. */
export function makeCodexPlugins(input: {
  readonly instanceId: ProviderInstanceId;
  readonly helper: CodexHelper;
  readonly launch: CodexLaunch;
}): ProviderPlugins {
  const failure = (detail: string) => (cause: unknown) =>
    new ProviderDriverError({ driver: DRIVER, instanceId: input.instanceId, detail, cause });
  return {
    list: input.helper
      .withClient(input.launch, ({ client }) => client.request("plugin/installed", {}))
      .pipe(
        Effect.timeout(PLUGINS_TIMEOUT),
        Effect.map(codexInstalledPlugins),
        Effect.mapError(failure("Codex could not list its plugins.")),
      ),
    setEnabled: (id, enabled) =>
      input.helper
        .withClient(input.launch, ({ client }) =>
          client.request("config/value/write", {
            keyPath: `plugins.${JSON.stringify(id)}.enabled`,
            value: enabled,
            mergeStrategy: "upsert",
          }),
        )
        .pipe(
          // A warm app-server may keep the plugin state it read at launch.
          Effect.andThen(input.helper.invalidateAll),
          Effect.timeout(PLUGINS_TIMEOUT),
          Effect.asVoid,
          Effect.mapError(failure(`Codex could not switch ${id}.`)),
        ),
  };
}
