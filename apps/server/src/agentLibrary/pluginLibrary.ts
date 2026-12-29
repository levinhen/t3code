import { AgentLibraryError, type AgentLibraryDriver, type AgentLibraryPlugin, type AgentLibraryPluginProvider } from "@t3tools/contracts/agentLibrary";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import { applyEdits, modify, parse as parseJsonc, type ParseError } from "jsonc-parser";

import { writeConfig } from "./nativeMcpCopies.ts";
import { isInside } from "./skillLibrary.ts";

/** Where each provider keeps its plugins and their switches; Cursor's aren't read yet. */
export interface PluginLibraryLayout {
  readonly claudeAgent: { readonly registry: string; readonly settings: string };
  /** The user's plugins folder first, then the app's and the CLI's built-in ones. */
  readonly antigravity: { readonly config: string; readonly folders: ReadonlyArray<string> };
  readonly codex: { readonly config: string; readonly cache: string };
  readonly installed: ReadonlyArray<AgentLibraryDriver>;
}

export type ProviderPlugin = Omit<AgentLibraryPlugin, "skills">;

/** A provider's plugins, each with the folder its skills load from when known. */
export interface PluginListing {
  readonly state: AgentLibraryPluginProvider["state"];
  readonly plugins: ReadonlyArray<{ readonly plugin: ProviderPlugin; readonly root?: string }>;
}

const JSON_FORMAT = { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } };

type JsonObject = Readonly<Record<string, unknown>>;

const table = (value: unknown): JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const text = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

/** A JSON object file. A missing file reads as empty; one that isn't an object is `unreadable`. */
const readJson = Effect.fn("AgentLibrary.readPluginJson")(function* (
  file: string,
): Effect.fn.Return<
  {
    readonly state: "missing" | "ok" | "unreadable";
    readonly text: string;
    readonly value: JsonObject;
  },
  never,
  FileSystem.FileSystem
> {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) {
    return { state: "missing", text: "", value: {} };
  }
  const content = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => undefined));
  const errors: ParseError[] = [];
  const parsed: unknown =
    content === undefined ? undefined : parseJsonc(content, errors, { allowTrailingComma: true });
  return content !== undefined &&
    errors.length === 0 &&
    Predicate.isObject(parsed) &&
    !Array.isArray(parsed)
    ? { state: "ok", text: content, value: table(parsed) }
    : { state: "unreadable", text: "", value: {} };
});

const describe = (
  id: string,
  manifest: JsonObject,
  enabled: boolean,
  origin: ProviderPlugin["origin"],
) => {
  const description = text(manifest.description);
  const version = text(manifest.version);
  return {
    id,
    name: text(manifest.displayName) ?? text(manifest.name) ?? id,
    ...(description === undefined ? {} : { description }),
    ...(version === undefined ? {} : { version }),
    ...(origin === undefined ? {} : { origin }),
    enabled,
  } satisfies ProviderPlugin;
};

/** Claude's user-scope installs; `enabledPlugins` in its settings switches each on. */
export const listClaudePlugins = Effect.fn("AgentLibrary.listClaudePlugins")(function* (
  layout: PluginLibraryLayout,
) {
  const path = yield* Path.Path;
  const registry = yield* readJson(layout.claudeAgent.registry);
  const settings = yield* readJson(layout.claudeAgent.settings);
  const switches = table(settings.value.enabledPlugins);
  const installs = Object.entries(table(registry.value.plugins)).toSorted(([left], [right]) =>
    left.localeCompare(right),
  );
  const plugins = yield* Effect.forEach(
    installs,
    ([id, records]) =>
      Effect.gen(function* () {
        const install = (Array.isArray(records) ? records : [])
          .map(table)
          .find((entry) => entry.scope === "user" && text(entry.installPath) !== undefined);
        if (install === undefined) return [];
        const root = path.resolve(text(install.installPath)!);
        const manifest = yield* readJson(path.join(root, ".claude-plugin", "plugin.json"));
        // Anthropic's marketplace also lists other companies' plugins.
        const official =
          id.endsWith("@claude-plugins-official") &&
          text(table(manifest.value.author).name) === "Anthropic";
        const plugin = describe(
          id,
          manifest.value,
          switches[id] === true,
          official ? "official" : undefined,
        );
        const version = text(install.version);
        return [{ plugin: version === undefined ? plugin : { ...plugin, version }, root }];
      }),
    { concurrency: 8 },
  );
  return {
    state: registry.state === "unreadable" || settings.state === "unreadable" ? "unreadable" : "ok",
    plugins: plugins.flat(),
  } satisfies PluginListing;
});

/** Antigravity's plugin folders; `plugins.<name>.enabled` in its config turns one off. */
export const listAntigravityPlugins = Effect.fn("AgentLibrary.listAntigravityPlugins")(function* (
  layout: PluginLibraryLayout,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* readJson(layout.antigravity.config);
  const switches = table(config.value.plugins);
  const seen = new Set<string>();
  const plugins: Array<PluginListing["plugins"][number]> = [];
  for (const [index, folder] of layout.antigravity.folders.entries()) {
    const names = yield* fs.readDirectory(folder).pipe(Effect.orElseSucceed(() => []));
    for (const id of names.toSorted()) {
      if (id.startsWith(".") || seen.has(id)) continue;
      const root = path.join(folder, id);
      const manifest = yield* readJson(path.join(root, "plugin.json"));
      if (manifest.state !== "ok") continue;
      seen.add(id);
      const entry = table(switches[id]);
      const origin =
        index > 0
          ? "builtIn"
          : table(entry.installedFrom).marketplace === "antigravity-plugins-official"
            ? "official"
            : undefined;
      plugins.push({ plugin: describe(id, manifest.value, entry.enabled !== false, origin), root });
    }
  }
  return {
    state: config.state === "unreadable" ? "unreadable" : "ok",
    plugins,
  } satisfies PluginListing;
});

/** Codex unpacks `name@marketplace` under its cache by marketplace, then name. */
export function codexPluginRoot(path: Path.Path, cache: string, id: string) {
  const separator = id.lastIndexOf("@");
  return separator <= 0
    ? undefined
    : path.join(cache, id.slice(separator + 1), id.slice(0, separator));
}

/** A skill a running provider reports loading. */
export interface LoadedSkill {
  readonly driver: string;
  readonly name: string;
  readonly path: string;
}

/** Each provider's plugins, with the skills its agents load from each now. */
export const listPlugins = Effect.fn("AgentLibrary.listPlugins")(function* (
  layout: PluginLibraryLayout,
  loaded: ReadonlyArray<LoadedSkill>,
  codex: PluginListing | undefined,
) {
  const path = yield* Path.Path;
  const listings: ReadonlyArray<readonly [AgentLibraryDriver, string, PluginListing | undefined]> =
    [
      ["claudeAgent", layout.claudeAgent.settings, yield* listClaudePlugins(layout)],
      ["codex", layout.codex.config, codex],
      ["antigravity", layout.antigravity.config, yield* listAntigravityPlugins(layout)],
    ];
  const skillsUnder = (driver: AgentLibraryDriver, root: string | undefined) =>
    root === undefined
      ? []
      : [
          ...new Set(
            loaded
              .filter((skill) => skill.driver === driver && isInside(path, root, skill.path))
              .map((skill) => skill.name),
          ),
        ].toSorted();
  return listings.flatMap(([driver, file, listing]) =>
    listing === undefined ||
    !layout.installed.includes(driver) ||
    (listing.state === "ok" && listing.plugins.length === 0)
      ? []
      : [
          {
            driver,
            path: file,
            state: listing.state,
            plugins: listing.plugins.map(({ plugin, root }) => ({
              ...plugin,
              skills: skillsUnder(driver, root),
            })),
          } satisfies AgentLibraryPluginProvider,
        ],
  );
});

/** Flips one switch in a JSON settings file, leaving the rest of the file as it was. */
const writeSwitch = Effect.fn("AgentLibrary.writePluginSwitch")(function* (
  file: string,
  keyPath: ReadonlyArray<string>,
  enabled: boolean,
) {
  const current = yield* readJson(file);
  if (current.state === "unreadable") {
    return yield* new AgentLibraryError({ reason: "filesystem", subject: file });
  }
  const before = current.state === "missing" ? "{}\n" : current.text;
  const next = applyEdits(before, modify(before, [...keyPath], enabled, JSON_FORMAT));
  if (next !== before) yield* writeConfig(file, next);
});

export const setPluginEnabled = Effect.fn("AgentLibrary.setPluginEnabled")(function* (
  layout: PluginLibraryLayout,
  driver: "claudeAgent" | "antigravity",
  id: string,
  enabled: boolean,
) {
  const listing =
    driver === "claudeAgent"
      ? yield* listClaudePlugins(layout)
      : yield* listAntigravityPlugins(layout);
  if (!listing.plugins.some(({ plugin }) => plugin.id === id)) {
    return yield* new AgentLibraryError({ reason: "missing", subject: id });
  }
  yield* driver === "claudeAgent"
    ? writeSwitch(layout.claudeAgent.settings, ["enabledPlugins", id], enabled)
    : writeSwitch(layout.antigravity.config, ["plugins", id, "enabled"], enabled);
});
