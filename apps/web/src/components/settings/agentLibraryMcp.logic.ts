import { AGENT_LIBRARY_DRIVERS, type AgentLibraryDriver } from "@t3tools/contracts/agentLibrary";
import { type McpServerConfig, McpServerName, type McpServerVariable } from "@t3tools/contracts/agentTools";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Schema from "effect/Schema";

export interface McpVariableDraft {
  /** Stable React key; never sent. */
  readonly key: string;
  readonly name: string;
  readonly value: string;
  readonly sensitive: boolean;
  /** The name a saved secret is stored under, while its value stays untouched. */
  readonly savedAs?: string;
}

export interface McpServerDraft {
  readonly name: string;
  readonly kind: "stdio" | "http";
  readonly command: string;
  /** One argument per line, so arguments with spaces need no quoting. */
  readonly args: string;
  readonly url: string;
  readonly variables: ReadonlyArray<McpVariableDraft>;
  readonly disabledProviders: ReadonlyArray<AgentLibraryDriver>;
}

let nextKey = 0;
const variableKey = () => `variable-${(nextKey += 1)}`;

export const EMPTY_MCP_SERVER_DRAFT: McpServerDraft = {
  name: "",
  kind: "stdio",
  command: "",
  args: "",
  url: "",
  variables: [],
  disabledProviders: [],
};

export function newMcpVariableDraft(): McpVariableDraft {
  return { key: variableKey(), name: "", value: "", sensitive: true };
}

const isLibraryDriver = (driver: string): driver is AgentLibraryDriver =>
  (AGENT_LIBRARY_DRIVERS as ReadonlyArray<string>).includes(driver);

export function mcpServerDraftFromConfig(name: string, config: McpServerConfig): McpServerDraft {
  const transport = config.transport;
  const variables = transport.type === "stdio" ? transport.env : transport.headers;
  return {
    name,
    kind: transport.type,
    command: transport.type === "stdio" ? transport.command : "",
    args: transport.type === "stdio" ? transport.args.join("\n") : "",
    url: transport.type === "http" ? transport.url : "",
    variables: variables.map((variable) => ({
      key: variableKey(),
      name: variable.name,
      value: variable.value,
      sensitive: variable.sensitive,
      ...(variable.valueRedacted === true ? { savedAs: variable.name } : {}),
    })),
    disabledProviders: (config.disabledProviders ?? []).flatMap((driver) =>
      isLibraryDriver(driver) ? [driver] : [],
    ),
  };
}

const isServerName = Schema.is(McpServerName);

export type McpServerDraftProblem = "name" | "taken" | "command" | "url" | "variable";

export function mcpServerDraftProblem(
  draft: McpServerDraft,
  takenNames: ReadonlyArray<string>,
): McpServerDraftProblem | undefined {
  if (!isServerName(draft.name.trim())) return "name";
  if (takenNames.includes(draft.name.trim())) return "taken";
  if (draft.kind === "stdio" && draft.command.trim().length === 0) return "command";
  if (draft.kind === "http" && !/^https?:\/\/\S+$/.test(draft.url.trim())) return "url";
  const names = draft.variables.map((variable) => variable.name.trim());
  if (names.some((name) => name.length === 0) || new Set(names).size !== names.length) {
    return "variable";
  }
  return undefined;
}

function variableOf(serverName: string, draft: McpVariableDraft): McpServerVariable {
  const name = draft.name.trim();
  // An untouched saved secret goes back empty, which keeps it; a rename says where it was.
  if (draft.savedAs !== undefined && draft.value.length === 0) {
    return {
      name,
      value: "",
      sensitive: true,
      valueRedacted: true,
      ...(draft.savedAs === name
        ? {}
        : { storedAs: { server: serverName, variable: draft.savedAs } }),
    };
  }
  return { name, value: draft.value, sensitive: draft.sensitive };
}

/** The config to save; it keeps what the form doesn't show (switch, OAuth client, other providers). */
export function mcpServerConfigFromDraft(
  draft: McpServerDraft,
  existing?: McpServerConfig,
): McpServerConfig {
  const name = draft.name.trim();
  const variables = draft.variables.map((variable) => variableOf(name, variable));
  // In the saved order, so an untouched save leaves settings.json as it was.
  const kept = (existing?.disabledProviders ?? []).filter(
    (driver) => !isLibraryDriver(driver) || draft.disabledProviders.includes(driver),
  );
  const disabledProviders = [
    ...kept,
    ...draft.disabledProviders
      .filter((driver) => !kept.includes(ProviderDriverKind.make(driver)))
      .map((driver) => ProviderDriverKind.make(driver)),
  ];
  const oauth =
    existing?.transport.type === "http" && existing.transport.oauth !== undefined
      ? { oauth: existing.transport.oauth }
      : {};
  return {
    enabled: existing?.enabled ?? true,
    ...(disabledProviders.length === 0 ? {} : { disabledProviders }),
    transport:
      draft.kind === "stdio"
        ? {
            type: "stdio",
            command: draft.command.trim(),
            args: draft.args
              .split("\n")
              .map((arg) => arg.trim())
              .filter((arg) => arg.length > 0),
            env: variables,
          }
        : { type: "http", url: draft.url.trim(), headers: variables, ...oauth },
  };
}
