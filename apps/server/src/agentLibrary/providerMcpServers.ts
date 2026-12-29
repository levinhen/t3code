import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type { McpProviderSessionTools } from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { agentTools } from "../mcp/resolveAgentTools.ts";
import type * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import type * as ServerSettingsModule from "../serverSettings.ts";

/** Drops the servers settings keep from this driver; the rest of the session's tools stay. */
export function toolsForDriver(
  tools: McpProviderSessionTools,
  settings: Pick<ServerSettings, "mcpServers">,
  driver: ProviderDriverKind,
): McpProviderSessionTools {
  const servers = tools.servers.filter(
    (server) => !(settings.mcpServers[server.name]?.disabledProviders ?? []).includes(driver),
  );
  return servers.length === tools.servers.length
    ? tools
    : agentTools(servers, tools.disabledSkills, tools.disabledAgentMcpServers);
}

/** A session's tools for the provider it runs on; unreadable settings or driver change nothing. */
export const toolsForProvider = Effect.fn("AgentLibrary.toolsForProvider")(function* (
  tools: McpProviderSessionTools,
  input: {
    readonly providerInstanceId: ProviderInstanceId;
    readonly registry: ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"];
    readonly serverSettings: Option.Option<ServerSettingsModule.ServerSettingsService["Service"]>;
  },
) {
  if (tools.servers.length === 0 || Option.isNone(input.serverSettings)) return tools;
  const resolved = yield* Effect.all([
    input.registry.get(input.providerInstanceId),
    input.serverSettings.value.getSettings,
  ]).pipe(Effect.option);
  if (Option.isNone(resolved)) return tools;
  const [adapter, settings] = resolved.value;
  return toolsForDriver(tools, settings, adapter.driver);
});
