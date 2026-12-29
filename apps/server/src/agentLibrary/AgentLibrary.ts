import { AGENT_LIBRARY_DRIVERS, AgentLibraryError, type AgentLibraryCollectAllSkillsResult, type AgentLibraryCollectSkillInput, type AgentLibraryGatherSkillResult, type AgentLibraryDriver, type AgentLibraryImportMcpServerInput, type AgentLibraryImportMcpServerResult, type AgentLibraryInstructions, type AgentLibraryNativeMcpServers, type AgentLibraryPlugins, type AgentLibraryRemoveSkillInput, type AgentLibraryRemoveSkillResult, type AgentLibrarySaveInstructionsInput, type AgentLibrarySetInstructionsTargetInput, type AgentLibrarySetNativeMcpCopiesInput, type AgentLibrarySetPluginEnabledInput, type AgentLibrarySetSkillEnabledInput, type AgentLibrarySetSkillGroupEnabledInput, type AgentLibrarySkills } from "@t3tools/contracts/agentLibrary";
import { ProviderDriverKind, defaultInstanceIdForDriver } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { isSkillDisabled } from "@t3tools/shared/agentTools";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import * as NativeMcpCopies from "./nativeMcpCopies.ts";
import * as NativeMcpServers from "./nativeMcpServers.ts";
import * as PluginLibrary from "./pluginLibrary.ts";
import * as SharedInstructions from "./sharedInstructions.ts";
import * as SkillLibrary from "./skillLibrary.ts";

export class AgentLibrary extends Context.Service<
  AgentLibrary,
  {
    readonly listSkills: Effect.Effect<AgentLibrarySkills, AgentLibraryError>;
    readonly collectSkill: (
      input: AgentLibraryCollectSkillInput,
    ) => Effect.Effect<AgentLibraryGatherSkillResult, AgentLibraryError>;
    readonly collectAllSkills: Effect.Effect<AgentLibraryCollectAllSkillsResult, AgentLibraryError>;
    readonly setSkillEnabled: (
      input: AgentLibrarySetSkillEnabledInput,
    ) => Effect.Effect<AgentLibraryGatherSkillResult, AgentLibraryError>;
    readonly setSkillGroupEnabled: (
      input: AgentLibrarySetSkillGroupEnabledInput,
    ) => Effect.Effect<AgentLibraryGatherSkillResult, AgentLibraryError>;
    readonly removeSkill: (
      input: AgentLibraryRemoveSkillInput,
    ) => Effect.Effect<AgentLibraryRemoveSkillResult, AgentLibraryError>;
    readonly linkSkills: Effect.Effect<void, AgentLibraryError>;
    readonly readInstructions: Effect.Effect<AgentLibraryInstructions, AgentLibraryError>;
    readonly saveInstructions: (
      input: AgentLibrarySaveInstructionsInput,
    ) => Effect.Effect<void, AgentLibraryError>;
    readonly setInstructionsTarget: (
      input: AgentLibrarySetInstructionsTargetInput,
    ) => Effect.Effect<void, AgentLibraryError>;
    readonly syncInstructions: Effect.Effect<void, AgentLibraryError>;
    readonly listNativeMcpServers: Effect.Effect<AgentLibraryNativeMcpServers, AgentLibraryError>;
    readonly importNativeMcpServer: (
      input: AgentLibraryImportMcpServerInput,
    ) => Effect.Effect<AgentLibraryImportMcpServerResult, AgentLibraryError>;
    readonly setNativeMcpCopies: (
      input: AgentLibrarySetNativeMcpCopiesInput,
    ) => Effect.Effect<void, AgentLibraryError>;
    readonly syncNativeMcpCopies: Effect.Effect<void, AgentLibraryError>;
    readonly listPlugins: Effect.Effect<AgentLibraryPlugins, AgentLibraryError>;
    readonly setPluginEnabled: (
      input: AgentLibrarySetPluginEnabledInput,
    ) => Effect.Effect<void, AgentLibraryError>;
  }
>()("t3/agentLibrary/AgentLibrary") {}

/** The home a default instance was pointed at in settings, if any. */
function configuredHome(settings: ServerSettings, driver: AgentLibraryDriver, home: string) {
  const config =
    settings.providerInstances[defaultInstanceIdForDriver(ProviderDriverKind.make(driver))]?.config;
  if (typeof config !== "object" || config === null || !("homePath" in config)) return undefined;
  const homePath = config.homePath;
  return typeof homePath === "string" && homePath.trim().length > 0
    ? expandHomePath(homePath.trim(), home)
    : undefined;
}

/** Each provider's folders and files as its default instance uses them. */
export const resolveLayout = Effect.fn("AgentLibrary.resolveLayout")(function* (
  settings: ServerSettings,
  stateDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const environment = yield* HostProcess.Environment;
  const claudeHome = path.resolve(
    configuredHome(settings, "claudeAgent", home) ??
      (environment.CLAUDE_CONFIG_DIR?.trim() || path.join(home, ".claude")),
  );
  const codexHome = path.resolve(
    configuredHome(settings, "codex", home) ?? path.join(home, ".codex"),
  );
  const cursorHome = path.join(home, ".cursor");
  const geminiHome = path.join(home, ".gemini");
  const homes: Record<AgentLibraryDriver, string> = {
    claudeAgent: claudeHome,
    codex: codexHome,
    cursor: cursorHome,
    antigravity: geminiHome,
  };
  const installed = yield* Effect.filter(AGENT_LIBRARY_DRIVERS, (driver) =>
    fs.exists(homes[driver]).pipe(Effect.orElseSucceed(() => false)),
  );
  const skills: SkillLibrary.SkillLibraryLayout = {
    library: path.join(home, ".agents", "skills"),
    disabled: path.join(home, ".agents", "skills-disabled"),
    trash: path.join(stateDir, "agent-library", "trash"),
    groups: path.join(home, ".agents", "skill-groups.json"),
    folders: {
      claudeAgent: [path.join(claudeHome, "skills")],
      codex: [path.join(codexHome, "skills")],
      cursor: [path.join(cursorHome, "skills")],
      antigravity: [
        path.join(geminiHome, "config", "skills"),
        path.join(geminiHome, "antigravity-cli", "skills"),
      ],
    },
    installed,
  };
  // Cursor has no global instructions file; it loads `.cursor/rules` from the project's folder
  // and every folder above it, so this rule reaches projects under the home folder.
  const instructions: SharedInstructions.SharedInstructionsLayout = {
    shared: path.join(home, ".agents", "AGENTS.md"),
    targets: {
      claudeAgent: path.join(claudeHome, "CLAUDE.md"),
      codex: path.join(codexHome, "AGENTS.md"),
      cursor: path.join(cursorHome, "rules", "t3code-shared.mdc"),
      antigravity: path.join(geminiHome, "GEMINI.md"),
    },
    installed,
  };
  // Claude keeps its user config beside the default config folder, or inside a custom one.
  const nativeMcp: NativeMcpServers.NativeMcpLayout = {
    configs: {
      claudeAgent:
        claudeHome === path.join(home, ".claude")
          ? path.join(home, ".claude.json")
          : path.join(claudeHome, ".claude.json"),
      codex: path.join(codexHome, "config.toml"),
      cursor: path.join(cursorHome, "mcp.json"),
      antigravity: path.join(geminiHome, "config", "mcp_config.json"),
    },
    copies: path.join(stateDir, "agent-library", "mcp-copies.json"),
  };
  const plugins: PluginLibrary.PluginLibraryLayout = {
    claudeAgent: {
      registry: path.join(claudeHome, "plugins", "installed_plugins.json"),
      settings: path.join(claudeHome, "settings.json"),
    },
    antigravity: {
      config: path.join(geminiHome, "config", "config.json"),
      folders: [
        path.join(geminiHome, "config", "plugins"),
        path.join(geminiHome, "antigravity", "builtin", "plugins"),
        path.join(geminiHome, "antigravity-cli", "builtin", "plugins"),
      ],
    },
    codex: {
      config: path.join(codexHome, "config.toml"),
      cache: path.join(codexHome, "plugins", "cache"),
    },
    installed,
  };
  return { skills, instructions, nativeMcp, plugins };
});

export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settingsService = yield* ServerSettingsModule.ServerSettingsService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const instanceRegistry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  // Moves and links read a folder, then change it; one at a time keeps that read current.
  const lock = yield* Semaphore.make(1);

  const layouts = settingsService.getSettings.pipe(
    Effect.mapError((cause) => new AgentLibraryError({ reason: "settings", cause })),
    Effect.flatMap((settings) => resolveLayout(settings, config.stateDir)),
  );
  const layout = Effect.map(layouts, (current) => current.skills);
  const instructionsLayout = Effect.map(layouts, (current) => current.instructions);
  const nativeMcpLayout = Effect.map(layouts, (current) => current.nativeMcp);
  const pluginLayout = Effect.map(layouts, (current) => current.plugins);
  const codexPlugins = instanceRegistry
    .getInstance(defaultInstanceIdForDriver(ProviderDriverKind.make("codex")))
    .pipe(Effect.map((instance) => instance?.plugins));
  const settingsFailure = (cause: unknown) => new AgentLibraryError({ reason: "settings", cause });
  const t3Servers = settingsService.getSettings.pipe(
    Effect.map((settings) => settings.mcpServers),
    Effect.mapError(settingsFailure),
  );

  // Providers rescan their skills on their own schedule; ask now so composers catch up.
  const rescan = (drivers: ReadonlyArray<AgentLibraryDriver>) =>
    Effect.forEach(drivers, (driver) => providerRegistry.refresh(ProviderDriverKind.make(driver)), {
      discard: true,
    }).pipe(Effect.forkDetach, Effect.asVoid);

  const mutate = <A>(
    effect: Effect.Effect<A, AgentLibraryError, FileSystem.FileSystem | Path.Path>,
  ) =>
    lock
      .withPermits(1)(effect)
      .pipe(
        Effect.tap(() => rescan(AGENT_LIBRARY_DRIVERS)),
        Effect.provide(services),
      );
  // Sessions read instructions files when they start; nothing to rescan.
  const write = <A>(
    effect: Effect.Effect<A, AgentLibraryError, FileSystem.FileSystem | Path.Path>,
  ) => lock.withPermits(1)(effect).pipe(Effect.provide(services));

  const syncAllCopies = Effect.gen(function* () {
    const current = yield* nativeMcpLayout;
    const servers = yield* t3Servers;
    yield* Effect.forEach(
      AGENT_LIBRARY_DRIVERS,
      (driver) => NativeMcpCopies.syncCopies(current, servers, driver, "keep"),
      { discard: true },
    );
  });

  // Copies follow T3's servers however they change: this page, an agent, or settings.json.
  yield* Stream.unwrap(
    Effect.map(settingsService.subscribeChanges, (changes) =>
      Stream.concat(Stream.succeed(undefined), changes),
    ),
  ).pipe(
    Stream.mapEffect(() =>
      t3Servers.pipe(
        Effect.map((servers) => NativeMcpCopies.fingerprint(servers)),
        Effect.orElseSucceed(() => ""),
      ),
    ),
    Stream.changes,
    Stream.runForEach(() =>
      write(syncAllCopies).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not update MCP server copies in provider configs", { cause }),
        ),
      ),
    ),
    Effect.forkScoped,
  );

  const hiddenSkills = settingsService.getSettings.pipe(
    Effect.map((settings) => settings.disabledSkills),
    Effect.mapError(settingsFailure),
  );
  // A skill in the library or the switched-off folder is on or off by where it is.
  const unhide = Effect.fn("AgentLibrary.unhideSkills")(function* (names: ReadonlyArray<string>) {
    const hidden = yield* hiddenSkills;
    const kept = hidden.filter((entry) => !isSkillDisabled(names, entry));
    if (kept.length === hidden.length) return;
    yield* settingsService
      .updateSettings({ disabledSkills: kept })
      .pipe(Effect.mapError(settingsFailure));
  });
  const gather = Effect.fn("AgentLibrary.gather")(function* (
    directory: string,
    options: Pick<SkillLibrary.GatherOptions, "enabled" | "prefer">,
  ) {
    const now = yield* DateTime.now;
    const hidden = yield* hiddenSkills;
    const result = yield* mutate(
      Effect.flatMap(layout, (current) =>
        SkillLibrary.gatherSkill(current, directory, { ...options, hidden, now }),
      ),
    );
    yield* unhide([result.name]);
    return { trashed: result.trashed };
  });

  return AgentLibrary.of({
    listSkills: Effect.gen(function* () {
      const current = yield* layout;
      return yield* SkillLibrary.listSkills(current, yield* providerRegistry.getProviders);
    }).pipe(Effect.provide(services), Effect.withSpan("AgentLibrary.listSkills")),
    collectSkill: Effect.fn("AgentLibrary.collectSkill")(function* (input) {
      return yield* gather(input.directory, { prefer: input.driver });
    }),
    collectAllSkills: Effect.gen(function* () {
      const now = yield* DateTime.now;
      const hidden = yield* hiddenSkills;
      const result = yield* mutate(
        Effect.flatMap(layout, (current) => SkillLibrary.collectAllSkills(current, hidden, now)),
      );
      yield* unhide(result.names);
      return { moved: result.moved, trashed: result.trashed };
    }).pipe(Effect.withSpan("AgentLibrary.collectAllSkills")),
    setSkillEnabled: Effect.fn("AgentLibrary.setSkillEnabled")(function* (input) {
      return yield* gather(input.directory, { enabled: input.enabled });
    }),
    setSkillGroupEnabled: Effect.fn("AgentLibrary.setSkillGroupEnabled")(function* (input) {
      const now = yield* DateTime.now;
      const result = yield* mutate(
        Effect.flatMap(layout, (current) =>
          SkillLibrary.setGroupEnabled(current, input.group, input.enabled, now),
        ),
      );
      yield* unhide(result.names);
      return { trashed: result.trashed };
    }),
    removeSkill: Effect.fn("AgentLibrary.removeSkill")(function* (input) {
      const now = yield* DateTime.now;
      return yield* mutate(
        Effect.flatMap(layout, (current) =>
          SkillLibrary.removeSkill(current, input.directory, now),
        ).pipe(Effect.map((trashPath) => ({ trashPath }))),
      );
    }),
    linkSkills: mutate(Effect.flatMap(layout, SkillLibrary.linkSkills)).pipe(
      Effect.withSpan("AgentLibrary.linkSkills"),
    ),
    readInstructions: Effect.flatMap(instructionsLayout, SharedInstructions.readInstructions).pipe(
      Effect.provide(services),
      Effect.withSpan("AgentLibrary.readInstructions"),
    ),
    saveInstructions: Effect.fn("AgentLibrary.saveInstructions")(function* (input) {
      yield* write(
        Effect.flatMap(instructionsLayout, (current) =>
          SharedInstructions.saveShared(current, input.content),
        ),
      );
    }),
    setInstructionsTarget: Effect.fn("AgentLibrary.setInstructionsTarget")(function* (input) {
      yield* write(
        Effect.flatMap(instructionsLayout, (current) =>
          SharedInstructions.setTarget(current, input.driver, input.enabled),
        ),
      );
    }),
    listNativeMcpServers: Effect.gen(function* () {
      const current = yield* nativeMcpLayout;
      const ledger = yield* NativeMcpCopies.readLedger(current.copies);
      const servers = yield* t3Servers;
      const configs = yield* NativeMcpServers.listNativeServers(current, (driver, natives) =>
        NativeMcpCopies.copiesState(
          ledger[driver],
          NativeMcpCopies.desiredCopies(driver, servers),
          natives,
        ),
      );
      return { configs };
    }).pipe(Effect.provide(services), Effect.withSpan("AgentLibrary.listNativeMcpServers")),
    // Import moves the server into T3 Code, so its switch decides for every provider; the
    // provider gets it back as T3 Code's copy. One T3 Code can't carry stays the provider's.
    importNativeMcpServer: Effect.fn("AgentLibrary.importNativeMcpServer")(function* (input) {
      return yield* write(
        Effect.gen(function* () {
          const current = yield* nativeMcpLayout;
          const result = yield* NativeMcpServers.importConfig(
            current,
            input.driver,
            input.name,
            yield* t3Servers,
          );
          const source = yield* NativeMcpServers.readConfig(
            input.driver,
            current.configs[input.driver],
          );
          const moved =
            source.state === "ok" &&
            NativeMcpCopies.canTakeOver(input.driver, source.text, input.name, result.config);
          const disabledProviders = moved
            ? result.disabledProviders.filter((driver) => driver !== input.driver)
            : result.disabledProviders;
          yield* settingsService
            .updateSettings({
              mcpServers: {
                [result.name]: {
                  ...result.config,
                  disabledProviders: disabledProviders.map((driver) =>
                    ProviderDriverKind.make(driver),
                  ),
                },
              },
            })
            .pipe(Effect.mapError(settingsFailure));
          if (moved) {
            yield* NativeMcpCopies.removeNativeServer(current, input.driver, input.name);
            yield* NativeMcpCopies.syncCopies(current, yield* t3Servers, input.driver, "on");
          }
          return { name: result.name, disabledProviders, moved };
        }),
      );
    }),
    syncInstructions: write(
      Effect.flatMap(instructionsLayout, SharedInstructions.syncTargets),
    ).pipe(Effect.withSpan("AgentLibrary.syncInstructions")),
    setNativeMcpCopies: Effect.fn("AgentLibrary.setNativeMcpCopies")(function* (input) {
      yield* write(
        Effect.gen(function* () {
          yield* NativeMcpCopies.syncCopies(
            yield* nativeMcpLayout,
            yield* t3Servers,
            input.driver,
            input.enabled ? "on" : "off",
          );
        }),
      );
    }),
    syncNativeMcpCopies: write(syncAllCopies).pipe(
      Effect.withSpan("AgentLibrary.syncNativeMcpCopies"),
    ),
    listPlugins: Effect.gen(function* () {
      const current = yield* pluginLayout;
      const path = yield* Path.Path;
      const source = yield* codexPlugins;
      const codex =
        source === undefined
          ? undefined
          : yield* source.list.pipe(
              Effect.map((plugins): PluginLibrary.PluginListing => ({
                state: "ok",
                plugins: plugins.map((plugin) => {
                  const root = PluginLibrary.codexPluginRoot(path, current.codex.cache, plugin.id);
                  return root === undefined ? { plugin } : { plugin, root };
                }),
              })),
              Effect.catchCause((cause) =>
                Effect.logWarning("Could not list Codex plugins", { cause }).pipe(
                  Effect.as<PluginLibrary.PluginListing>({ state: "unreadable", plugins: [] }),
                ),
              ),
            );
      const loaded = (yield* providerRegistry.getProviders)
        .filter((provider) => provider.enabled)
        .flatMap((provider) =>
          provider.skills.map((skill) => ({ driver: provider.driver, ...skill })),
        );
      return { providers: yield* PluginLibrary.listPlugins(current, loaded, codex) };
    }).pipe(Effect.provide(services), Effect.withSpan("AgentLibrary.listPlugins")),
    setPluginEnabled: Effect.fn("AgentLibrary.setPluginEnabled")(function* (input) {
      const { driver, id, enabled } = input;
      if (driver === "cursor") {
        return yield* new AgentLibraryError({ reason: "missing", subject: id });
      }
      if (driver === "codex") {
        const source = yield* codexPlugins;
        if (source === undefined) {
          return yield* new AgentLibraryError({ reason: "provider", subject: "Codex" });
        }
        return yield* mutate(
          source
            .setEnabled(id, enabled)
            .pipe(
              Effect.mapError(
                (cause) => new AgentLibraryError({ reason: "provider", subject: "Codex", cause }),
              ),
            ),
        );
      }
      yield* mutate(
        Effect.flatMap(pluginLayout, (current) =>
          PluginLibrary.setPluginEnabled(current, driver, id, enabled),
        ),
      );
    }),
  });
});

export const layer = Layer.effect(AgentLibrary, make);
