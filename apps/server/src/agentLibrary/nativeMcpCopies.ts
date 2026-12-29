import { AgentLibraryError, type AgentLibraryDriver, type AgentLibraryNativeMcpCopies, type AgentLibraryNativeMcpSkip } from "@t3tools/contracts/agentLibrary";
import type { McpServerConfig, McpServerTransport, McpServerVariable } from "@t3tools/contracts/agentTools";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { applyEdits, modify, parse as parseJsonc } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";

import * as ManagedBlock from "./managedBlock.ts";
import {
  type NativeMcpLayout,
  nativeEntries,
  readConfig,
  serversByName,
} from "./nativeMcpServers.ts";

type Copy = Readonly<Record<string, unknown>>;
type Skip = AgentLibraryNativeMcpSkip["reason"];

/** Per provider that has copies turned on, the servers T3 Code wrote into its config. */
const CopyLedger = Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Unknown));
export type CopyLedger = typeof CopyLedger.Type;
const ledgerJson = Schema.fromJsonString(CopyLedger);

// `${NAME}` and `${NAME:-default}` as T3 Code reads them, and `${env:NAME}`.
const REFERENCE = /\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;
const WHOLE_REFERENCE = /^\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}$/;
const BEARER_REFERENCE = /^Bearer \$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}$/;

const CODEX_MARKERS: ManagedBlock.BlockMarkers = {
  start: "# BEGIN T3 CODE MCP SERVERS",
  end: "# END T3 CODE MCP SERVERS",
};
const CODEX_START_LINE = `${CODEX_MARKERS.start} (copies of T3 Code's servers; edit them in T3 Code)`;

const JSON_FORMAT = { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } };

const hasReference = (value: string) => value.search(REFERENCE) !== -1;

/**
 * `value` with its references as `driver` expands them: Claude reads T3's own syntax, Cursor only
 * `${env:NAME}`. Undefined when the provider has no way to write one of them.
 */
function withReferences(driver: AgentLibraryDriver, value: string): string | undefined {
  let expressible = true;
  const written = value.replace(REFERENCE, (match, name: string, fallback?: string) => {
    if (driver === "claudeAgent") {
      return fallback === undefined ? `\${${name}}` : `\${${name}:-${fallback}}`;
    }
    if (driver === "cursor" && fallback === undefined) return `\${env:${name}}`;
    expressible = false;
    return match;
  });
  return expressible ? written : undefined;
}

const allDefined = <A>(values: ReadonlyArray<A | undefined>): values is ReadonlyArray<A> =>
  values.every((value) => value !== undefined);

function nonEmpty(key: string, value: ReadonlyArray<string> | Readonly<Record<string, string>>) {
  return (Array.isArray(value) ? value.length : Object.keys(value).length) > 0
    ? { [key]: value }
    : {};
}

function jsonCopy(driver: AgentLibraryDriver, transport: McpServerTransport): Copy | Skip {
  const text = (value: string) => withReferences(driver, value);
  const variables = (list: ReadonlyArray<McpServerVariable>) => {
    const values = list.map((variable) => text(variable.value));
    return allDefined(values)
      ? Object.fromEntries(list.map((variable, index) => [variable.name, values[index]!]))
      : undefined;
  };
  if (transport.type === "stdio") {
    const command = text(transport.command);
    const args = transport.args.map(text);
    const env = variables(transport.env);
    if (command === undefined || !allDefined(args) || env === undefined) return "variables";
    return {
      ...(driver === "claudeAgent" ? { type: "stdio" } : {}),
      command,
      ...nonEmpty("args", args),
      ...nonEmpty("env", env),
    };
  }
  const url = text(transport.url);
  const headers = variables(transport.headers);
  if (url === undefined || headers === undefined) return "variables";
  return {
    ...(driver === "claudeAgent" ? { type: "http" } : {}),
    // Antigravity names a server's URL `serverUrl`.
    [driver === "antigravity" ? "serverUrl" : "url"]: url,
    ...nonEmpty("headers", headers),
  };
}

/** Codex reads no references inside values, only whole variables it passes through. */
function codexCopy(transport: McpServerTransport): Copy | Skip {
  if (transport.type === "stdio") {
    if (hasReference(transport.command) || transport.args.some(hasReference)) return "variables";
    const env: Record<string, string> = {};
    const passed: string[] = [];
    for (const variable of transport.env) {
      if (WHOLE_REFERENCE.exec(variable.value)?.[1] === variable.name) passed.push(variable.name);
      else if (hasReference(variable.value)) return "variables";
      else env[variable.name] = variable.value;
    }
    return {
      command: transport.command,
      ...nonEmpty("args", transport.args),
      ...nonEmpty("env", env),
      ...nonEmpty("env_vars", passed),
    };
  }
  if (hasReference(transport.url)) return "variables";
  let bearer: string | undefined;
  const headers: Record<string, string> = {};
  const fromEnvironment: Record<string, string> = {};
  for (const header of transport.headers) {
    const token =
      header.name.toLowerCase() === "authorization"
        ? BEARER_REFERENCE.exec(header.value)?.[1]
        : undefined;
    const whole = WHOLE_REFERENCE.exec(header.value)?.[1];
    if (token !== undefined && bearer === undefined) bearer = token;
    else if (whole !== undefined) fromEnvironment[header.name] = whole;
    else if (hasReference(header.value)) return "variables";
    else headers[header.name] = header.value;
  }
  return {
    url: transport.url,
    ...(bearer === undefined ? {} : { bearer_token_env_var: bearer }),
    ...nonEmpty("http_headers", headers),
    ...nonEmpty("env_http_headers", fromEnvironment),
  };
}

/** A T3 server as `driver`'s own config writes it, or why it can't go there. */
export function nativeCopyOf(driver: AgentLibraryDriver, config: McpServerConfig): Copy | Skip {
  if (config.transport.type === "http" && config.transport.oauth !== undefined) return "oauth";
  return driver === "codex" ? codexCopy(config.transport) : jsonCopy(driver, config.transport);
}

/** The T3 servers `driver` gets, as copies for its config. */
export function desiredCopies(
  driver: AgentLibraryDriver,
  servers: ServerSettings["mcpServers"],
): Readonly<Record<string, Copy | Skip>> {
  return Object.fromEntries(
    Object.entries(servers)
      .filter(
        ([, config]) =>
          config.enabled && !(config.disabledProviders ?? []).some((kind) => kind === driver),
      )
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([name, config]) => [name, nativeCopyOf(driver, config)]),
  );
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).toSorted(([left], [right]) => left.localeCompare(right)),
        )
      : item,
  );
}

export const sameServers = (left: unknown, right: unknown) => canonical(left) === canonical(right);

/** Changes when any server's config does, secrets included; only compared in memory. */
export const fingerprint = (servers: ServerSettings["mcpServers"]) => canonical(servers);

export interface CopyPlan {
  /** Every copy the config should hold. */
  readonly write: Readonly<Record<string, Copy>>;
  /** Copies T3 Code wrote earlier that no longer belong there. */
  readonly remove: ReadonlyArray<string>;
  readonly skipped: ReadonlyArray<AgentLibraryNativeMcpSkip>;
  readonly stale: boolean;
}

/** A provider's own server is never replaced: only names T3 Code wrote are its to change. */
export function planCopies(
  desired: Readonly<Record<string, Copy | Skip>>,
  natives: Readonly<Record<string, unknown>>,
  owned: Readonly<Record<string, unknown>>,
): CopyPlan {
  const write: Record<string, Copy> = {};
  const skipped: AgentLibraryNativeMcpSkip[] = [];
  for (const [name, copy] of Object.entries(desired)) {
    if (typeof copy === "string") skipped.push({ name, reason: copy });
    else if (Object.hasOwn(natives, name) && !Object.hasOwn(owned, name)) {
      skipped.push({ name, reason: "taken" });
    } else write[name] = copy;
  }
  const remove = Object.keys(owned).filter((name) => !Object.hasOwn(write, name));
  const stale =
    Object.entries(write).some(([name, copy]) => !sameServers(natives[name], copy)) ||
    remove.some((name) => Object.hasOwn(natives, name));
  return { write, remove, skipped, stale };
}

export function copiesState(
  owned: Readonly<Record<string, unknown>> | undefined,
  desired: Readonly<Record<string, Copy | Skip>>,
  natives: Readonly<Record<string, unknown>>,
): { readonly copies: AgentLibraryNativeMcpCopies; readonly copied: ReadonlySet<string> } {
  if (owned === undefined) {
    return { copies: { enabled: false, stale: false, skipped: [] }, copied: new Set() };
  }
  const plan = planCopies(desired, natives, owned);
  return {
    copies: { enabled: true, stale: plan.stale, skipped: plan.skipped },
    copied: new Set(Object.keys(owned).filter((name) => Object.hasOwn(natives, name))),
  };
}

const tomlKey = (key: string) => (/^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key));

// JSON string escapes are valid in TOML basic strings.
function tomlValue(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(tomlValue).join(", ")}]`;
  const pairs = Object.entries(value as Record<string, unknown>);
  return `{ ${pairs.map(([key, item]) => `${tomlKey(key)} = ${tomlValue(item)}`).join(", ")} }`;
}

export function renderCodexBlock(copies: Readonly<Record<string, Copy>>): string {
  const tables = Object.entries(copies).map(([name, copy]) =>
    [
      `[mcp_servers.${tomlKey(name)}]`,
      ...Object.entries(copy).map(([key, value]) => `${tomlKey(key)} = ${tomlValue(value)}`),
    ].join("\n"),
  );
  return [CODEX_START_LINE, tables.join("\n\n"), CODEX_MARKERS.end].join("\n");
}

/** The config's text with the plan applied; the rest of the file stays as it was. */
export function withCopies(
  driver: AgentLibraryDriver,
  text: string,
  plan: Pick<CopyPlan, "write" | "remove">,
  natives: Readonly<Record<string, unknown>>,
): string {
  if (driver === "codex") {
    return Object.keys(plan.write).length === 0
      ? ManagedBlock.removeBlock(text, CODEX_MARKERS)
      : ManagedBlock.replaceBlock(text, CODEX_MARKERS, renderCodexBlock(plan.write));
  }
  const edits: ReadonlyArray<readonly [string, Copy | undefined]> = [
    ...Object.entries(plan.write).filter(([name, copy]) => !sameServers(natives[name], copy)),
    ...plan.remove
      .filter((name) => Object.hasOwn(natives, name))
      .map((name) => [name, undefined] as const),
  ];
  if (edits.length === 0) return text;
  let next = text.trim().length === 0 ? "{}\n" : text;
  for (const [name, copy] of edits) {
    next = applyEdits(next, modify(next, ["mcpServers", name], copy, JSON_FORMAT));
  }
  // Removing the last server leaves `{\n  }`; write it as it most likely was.
  const left: unknown = parseJsonc(next, [], { allowTrailingComma: true });
  const serversLeft = Predicate.isObject(left) ? left.mcpServers : undefined;
  return Predicate.isObject(serversLeft) && Object.keys(serversLeft).length === 0
    ? applyEdits(next, modify(next, ["mcpServers"], {}, JSON_FORMAT))
    : next;
}

/** What T3 Code carries from a provider's server entry; anything else stays with the provider. */
const CARRIED_KEYS = new Set([
  "type",
  "command",
  "args",
  "env",
  "env_vars",
  "url",
  "serverUrl",
  "httpUrl",
  "headers",
  "http_headers",
  "env_http_headers",
  "bearer_token_env_var",
  "enabled",
  "disabled",
]);

/** One `[a."b".c]` header's keys, or undefined for a header this reader doesn't follow. */
function tomlHeaderKeys(header: string): string[] | undefined {
  const keys: string[] = [];
  const segment = /\s*(?:([A-Za-z0-9_-]+)|"((?:[^"\\]|\\.)*)"|'([^']*)')\s*(\.|$)/y;
  let index = 0;
  while (index < header.length) {
    segment.lastIndex = index;
    const match = segment.exec(header);
    if (match === null) return undefined;
    keys.push(match[1] ?? match[3] ?? (JSON.parse(`"${match[2]}"`) as string));
    index = segment.lastIndex;
    if (match[4] === "") break;
  }
  return keys;
}

/** `[mcp_servers.<name>]` and its sub-tables cut out; the rest of the file stays as written. */
function withoutCodexServer(text: string, name: string): string {
  const kept: string[] = [];
  let skipping = false;
  for (const line of text.split("\n")) {
    const header = /^\s*\[\[?([^\]]*)\]\]?\s*(?:#.*)?$/.exec(line);
    if (header !== null) {
      const keys = tomlHeaderKeys(header[1]!);
      const wasSkipping = skipping;
      skipping = keys !== undefined && keys[0] === "mcp_servers" && keys[1] === name;
      if (skipping && !wasSkipping) {
        while (kept.length > 0 && kept.at(-1)!.trim() === "") kept.pop();
      } else if (!skipping && wasSkipping && kept.length > 0) kept.push("");
    }
    if (!skipping) kept.push(line);
  }
  const next = kept.join("\n");
  return text.endsWith("\n") && !next.endsWith("\n") ? `${next}\n` : next;
}

function parsedConfig(driver: AgentLibraryDriver, text: string): unknown {
  if (driver === "codex") return parseToml(text);
  return parseJsonc(text, [], { allowTrailingComma: true });
}

/** The parsed config without one server, with an emptied servers table left out. */
function withoutParsedServer(driver: AgentLibraryDriver, parsed: unknown, name: string) {
  const key = driver === "codex" ? "mcp_servers" : "mcpServers";
  if (!Predicate.isObject(parsed)) return parsed;
  const { [key]: servers, ...rest } = parsed as Record<string, unknown>;
  if (!Predicate.isObject(servers)) return rest;
  const { [name]: _removed, ...others } = servers as Record<string, unknown>;
  return Object.keys(others).length === 0 ? rest : { ...rest, [key]: others };
}

/**
 * The config's text without the provider's own server `name`, or undefined when the cut can't be
 * shown to change nothing else (a server written inline, say).
 */
export function withoutNativeServer(
  driver: AgentLibraryDriver,
  text: string,
  name: string,
): string | undefined {
  const next =
    driver === "codex"
      ? withoutCodexServer(text, name)
      : applyEdits(text, modify(text, ["mcpServers", name], undefined, JSON_FORMAT));
  try {
    const expected = withoutParsedServer(driver, parsedConfig(driver, text), name);
    const actual = withoutParsedServer(driver, parsedConfig(driver, next), name);
    const gone = !nativeEntries(driver, next).some((entry) => entry.name === name);
    return gone && sameServers(expected, actual) ? next : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether T3 Code can take a provider's server over: it carries every setting the entry has,
 * can write the server back as its copy, and can cut it out of the file cleanly.
 */
export function canTakeOver(
  driver: AgentLibraryDriver,
  text: string,
  name: string,
  config: McpServerConfig,
): boolean {
  const raw = nativeEntries(driver, text).find((entry) => entry.name === name)?.raw;
  if (!Predicate.isObject(raw)) return false;
  if (Object.keys(raw).some((key) => !CARRIED_KEYS.has(key))) return false;
  if (typeof nativeCopyOf(driver, config) === "string") return false;
  return withoutNativeServer(driver, text, name) !== undefined;
}

const fail = (subject: string) => (cause: unknown) =>
  new AgentLibraryError({ reason: "filesystem", subject, cause });

export const readLedger = Effect.fn("AgentLibrary.readMcpCopyLedger")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) return {};
  return yield* fs
    .readFileString(file)
    .pipe(Effect.flatMap(Schema.decodeEffect(ledgerJson)), Effect.mapError(fail(file)));
});

const writeLedger = Effect.fn("AgentLibrary.writeMcpCopyLedger")(function* (
  file: string,
  ledger: CopyLedger,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* Schema.encodeEffect(ledgerJson)(ledger).pipe(Effect.mapError(fail(file)));
  yield* fs
    .makeDirectory(path.dirname(file), { recursive: true })
    .pipe(Effect.mapError(fail(file)));
  yield* fs.writeFileString(file, text).pipe(Effect.mapError(fail(file)));
});

/**
 * Providers rewrite these files while they run, so a reader must never see half of one: write
 * beside the real file (a dotfiles symlink stays a symlink), then rename over it.
 */
export const writeConfig = Effect.fn("AgentLibrary.writeNativeMcpConfig")(function* (
  file: string,
  text: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = yield* fs.realPath(file).pipe(Effect.orElseSucceed(() => file));
  yield* fs
    .makeDirectory(path.dirname(target), { recursive: true })
    .pipe(Effect.mapError(fail(target)));
  const mode = yield* fs.stat(target).pipe(
    Effect.map((info) => info.mode & 0o777),
    // A new config holds secrets.
    Effect.orElseSucceed(() => 0o600),
  );
  const temporary = `${target}.t3code-tmp`;
  yield* fs.writeFileString(temporary, text, { mode }).pipe(Effect.mapError(fail(target)));
  yield* fs.rename(temporary, target).pipe(Effect.mapError(fail(target)));
});

/** Cuts the provider's own server `name` out of its config, which T3 Code now holds instead. */
export const removeNativeServer = Effect.fn("AgentLibrary.removeNativeMcpServer")(function* (
  layout: NativeMcpLayout,
  driver: AgentLibraryDriver,
  name: string,
) {
  const file = layout.configs[driver];
  const config = yield* readConfig(driver, file);
  const next = config.state === "ok" ? withoutNativeServer(driver, config.text, name) : undefined;
  if (next === undefined) {
    return yield* new AgentLibraryError({ reason: "filesystem", subject: file });
  }
  if (next !== config.text) yield* writeConfig(file, next);
});

/**
 * Brings `driver`'s config in line with T3's servers. `on` and `off` turn copies on or off;
 * `keep` updates them only where they're on.
 */
export const syncCopies = Effect.fn("AgentLibrary.syncNativeMcpCopies")(function* (
  layout: NativeMcpLayout,
  servers: ServerSettings["mcpServers"],
  driver: AgentLibraryDriver,
  mode: "on" | "off" | "keep",
) {
  const ledger = yield* readLedger(layout.copies);
  const owned = ledger[driver];
  if (owned === undefined && mode !== "on") return;
  const file = layout.configs[driver];
  const config = yield* readConfig(driver, file);
  if (config.state === "unreadable") {
    return yield* new AgentLibraryError({ reason: "filesystem", subject: file });
  }
  const natives = serversByName(config.entries);
  const plan =
    mode === "off"
      ? { write: {}, remove: Object.keys(owned ?? {}) }
      : planCopies(desiredCopies(driver, servers), natives, owned ?? {});
  const next = withCopies(driver, config.text, plan, natives);
  const { [driver]: _previous, ...others } = ledger;
  if (next !== config.text) {
    yield* Effect.try({ try: () => nativeEntries(driver, next), catch: fail(file) });
    // Recorded first, so a failed write leaves T3 Code still owning what it may have written.
    yield* writeLedger(layout.copies, { ...others, [driver]: { ...owned, ...plan.write } });
    yield* writeConfig(file, next);
  }
  const settled = mode === "off" ? others : { ...others, [driver]: plan.write };
  if (!sameServers(settled, ledger)) yield* writeLedger(layout.copies, settled);
});
