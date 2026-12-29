import { AGENT_LIBRARY_DRIVERS, AgentLibraryError, type AgentLibraryDriver, type AgentLibraryNativeMcpConfig, type AgentLibraryNativeMcpCopies, type AgentLibraryNativeMcpServer } from "@t3tools/contracts/agentLibrary";
import { type McpServerConfig, McpServerName, type McpServerTransport, type McpServerVariable, mcpServerTransportSummary } from "@t3tools/contracts/agentTools";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { parse as parseJsonc, type ParseError } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";

/** Each provider's own MCP config file. */
export interface NativeMcpLayout {
  readonly configs: Readonly<Record<AgentLibraryDriver, string>>;
  /** What T3 Code copied into each config, so it can update and remove only its own servers. */
  readonly copies: string;
}

export interface NativeMcpEntry {
  readonly name: string;
  readonly enabled: boolean;
  readonly raw: unknown;
}

const isServerName = Schema.is(McpServerName);

/** A T3 server name for a provider's server name, if one can be made from it. */
export function importNameOf(name: string): McpServerName | undefined {
  const normalized = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/-+$/, "")
    .slice(0, 48);
  return isServerName(normalized) ? normalized : undefined;
}

function serversTable(value: unknown): Record<string, unknown> {
  return Predicate.isObject(value) && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The servers in a config file's text; throws when the text isn't the file's format. */
export function nativeEntries(driver: AgentLibraryDriver, text: string): NativeMcpEntry[] {
  // agy's CLI writes an empty config before it has any server.
  if (text.trim().length === 0) return [];
  let servers: Record<string, unknown>;
  if (driver === "codex") {
    servers = serversTable(parseToml(text).mcp_servers);
  } else if (driver === "cursor") {
    const errors: ParseError[] = [];
    const parsed: unknown = parseJsonc(text, errors, { allowTrailingComma: true });
    if (errors.length > 0) throw new Error("Invalid JSONC");
    servers = serversTable(Predicate.isObject(parsed) ? parsed.mcpServers : undefined);
  } else {
    const parsed: unknown = JSON.parse(text);
    servers = serversTable(Predicate.isObject(parsed) ? parsed.mcpServers : undefined);
  }
  return Object.entries(servers).map(([name, raw]) => ({
    name,
    raw,
    enabled: !Predicate.isObject(raw) || (raw.enabled !== false && raw.disabled !== true),
  }));
}

const stringsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** A literal value is a secret; a `${NAME}` reference only names one. */
const variable = (name: string, value: string): McpServerVariable => ({
  name,
  value,
  sensitive: !value.includes("${"),
});

const variablesOf = (value: unknown): McpServerVariable[] =>
  Object.entries(serversTable(value)).flatMap(([name, item]) =>
    typeof item === "string" ? [variable(name, item)] : [],
  );

/** A provider's server as T3 runs it; undefined for what T3 can't run, such as SSE. */
export function nativeTransport(raw: unknown): McpServerTransport | undefined {
  if (!Predicate.isObject(raw)) return undefined;
  if (typeof raw.command === "string" && raw.command.trim().length > 0) {
    return {
      type: "stdio",
      command: raw.command.trim(),
      args: stringsOf(raw.args),
      // Codex passes `env_vars` through from its own environment.
      env: [
        ...variablesOf(raw.env),
        ...stringsOf(raw.env_vars).map((name) => variable(name, `\${${name}}`)),
      ],
    };
  }
  if (raw.type === "sse" || raw.transport === "sse") return undefined;
  // Antigravity and Google's docs write `serverUrl`; Gemini's CLI writes `httpUrl`.
  const url = [raw.url, raw.serverUrl, raw.httpUrl].find(
    (candidate): candidate is string => typeof candidate === "string",
  );
  if (url === undefined || !/^https?:\/\//.test(url.trim())) return undefined;
  const headers = [
    ...variablesOf(raw.headers),
    // Codex: literal headers, headers read from variables, and a bearer token's variable.
    ...variablesOf(raw.http_headers),
    ...Object.entries(serversTable(raw.env_http_headers)).flatMap(([name, item]) =>
      typeof item === "string" ? [variable(name, `\${${item}}`)] : [],
    ),
    ...(typeof raw.bearer_token_env_var === "string"
      ? [variable("Authorization", `Bearer \${${raw.bearer_token_env_var}}`)]
      : []),
  ];
  return { type: "http", url: url.trim(), headers };
}

export const readConfig = Effect.fn("AgentLibrary.readNativeMcpConfig")(function* (
  driver: AgentLibraryDriver,
  file: string,
) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) {
    return { state: "missing" as const, text: "", entries: [] };
  }
  const read = yield* fs.readFileString(file).pipe(
    Effect.flatMap((text) =>
      Effect.try({
        try: () => ({ text, entries: nativeEntries(driver, text) }),
        catch: (cause) => new AgentLibraryError({ reason: "filesystem", subject: file, cause }),
      }),
    ),
    Effect.option,
  );
  return Option.isSome(read)
    ? { state: "ok" as const, ...read.value }
    : { state: "unreadable" as const, text: "", entries: [] };
});

/** A config's servers by name, as the provider wrote them. */
export const serversByName = (entries: ReadonlyArray<NativeMcpEntry>) =>
  Object.fromEntries(entries.map((entry) => [entry.name, entry.raw]));

export const listNativeServers = Effect.fn("AgentLibrary.listNativeMcpServers")(function* (
  layout: NativeMcpLayout,
  copiesOf: (
    driver: AgentLibraryDriver,
    servers: Readonly<Record<string, unknown>>,
  ) => { readonly copies: AgentLibraryNativeMcpCopies; readonly copied: ReadonlySet<string> },
) {
  return yield* Effect.forEach(
    AGENT_LIBRARY_DRIVERS,
    (driver) =>
      readConfig(driver, layout.configs[driver]).pipe(
        Effect.map(({ state, entries }): AgentLibraryNativeMcpConfig => {
          const { copies, copied } = copiesOf(driver, serversByName(entries));
          return {
            driver,
            path: layout.configs[driver],
            state,
            copies,
            servers: entries.map((entry): AgentLibraryNativeMcpServer => {
              const transport = nativeTransport(entry.raw);
              const importName = transport === undefined ? undefined : importNameOf(entry.name);
              const url = Predicate.isObject(entry.raw) ? entry.raw.url : undefined;
              return {
                name: entry.name,
                summary:
                  transport !== undefined
                    ? mcpServerTransportSummary(transport)
                    : typeof url === "string"
                      ? url
                      : "",
                enabled: entry.enabled,
                ...(importName === undefined ? {} : { importName }),
                copied: copied.has(entry.name),
              };
            }),
          };
        }),
      ),
    { concurrency: "unbounded" },
  );
});

/**
 * A provider's server as a T3 server. Providers that already have it under the same name keep
 * their own copy, so T3 leaves it out of their sessions instead of adding a second one.
 */
export const importConfig = Effect.fn("AgentLibrary.importNativeMcpServer")(function* (
  layout: NativeMcpLayout,
  driver: AgentLibraryDriver,
  name: string,
  t3Servers: Readonly<Record<string, unknown>>,
) {
  const source = yield* readConfig(driver, layout.configs[driver]);
  const entry = source.entries.find((candidate) => candidate.name === name);
  const transport = entry === undefined ? undefined : nativeTransport(entry.raw);
  const importName = transport === undefined ? undefined : importNameOf(name);
  if (entry === undefined || transport === undefined || importName === undefined) {
    return yield* new AgentLibraryError({ reason: "missing", subject: name });
  }
  if (importName in t3Servers) {
    return yield* new AgentLibraryError({ reason: "taken", subject: importName });
  }
  const holders = yield* Effect.filter(AGENT_LIBRARY_DRIVERS, (candidate) =>
    candidate === driver
      ? Effect.succeed(true)
      : readConfig(candidate, layout.configs[candidate]).pipe(
          Effect.map(({ entries }) =>
            entries.some((other) => importNameOf(other.name) === importName),
          ),
        ),
  );
  const config: McpServerConfig = {
    enabled: entry.enabled,
    disabledProviders: holders.map((holder) => ProviderDriverKind.make(holder)),
    transport,
  };
  return { name: importName, config, disabledProviders: holders };
});
