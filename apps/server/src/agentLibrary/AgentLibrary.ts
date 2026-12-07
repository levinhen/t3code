import {
  AGENT_LIBRARY_DRIVERS,
  AgentLibraryError,
  type AgentLibraryCollectSkillInput,
  type AgentLibraryDriver,
  type AgentLibraryRemoveSkillInput,
  type AgentLibraryRemoveSkillResult,
  type AgentLibrarySkills,
  ProviderDriverKind,
  type ServerSettings,
  defaultInstanceIdForDriver,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import * as SkillLibrary from "./skillLibrary.ts";

export class AgentLibrary extends Context.Service<
  AgentLibrary,
  {
    readonly listSkills: Effect.Effect<AgentLibrarySkills, AgentLibraryError>;
    readonly collectSkill: (
      input: AgentLibraryCollectSkillInput,
    ) => Effect.Effect<void, AgentLibraryError>;
    readonly removeSkill: (
      input: AgentLibraryRemoveSkillInput,
    ) => Effect.Effect<AgentLibraryRemoveSkillResult, AgentLibraryError>;
    readonly linkSkills: Effect.Effect<void, AgentLibraryError>;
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

/** Each provider's folders as its default instance uses them. */
export const resolveSkillLibraryLayout = Effect.fn("AgentLibrary.resolveLayout")(function* (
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
  return {
    library: path.join(home, ".agents", "skills"),
    trash: path.join(stateDir, "agent-library", "trash"),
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
  } satisfies SkillLibrary.SkillLibraryLayout;
});

export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settingsService = yield* ServerSettingsModule.ServerSettingsService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  // Moves and links read a folder, then change it; one at a time keeps that read current.
  const lock = yield* Semaphore.make(1);

  const layout = settingsService.getSettings.pipe(
    Effect.mapError((cause) => new AgentLibraryError({ reason: "settings", cause })),
    Effect.flatMap((settings) => resolveSkillLibraryLayout(settings, config.stateDir)),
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

  return AgentLibrary.of({
    listSkills: Effect.gen(function* () {
      const current = yield* layout;
      return yield* SkillLibrary.listSkills(current, yield* providerRegistry.getProviders);
    }).pipe(Effect.provide(services), Effect.withSpan("AgentLibrary.listSkills")),
    collectSkill: Effect.fn("AgentLibrary.collectSkill")(function* (input) {
      yield* mutate(
        Effect.flatMap(layout, (current) =>
          SkillLibrary.collectSkill(current, input.driver, input.directory),
        ),
      );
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
  });
});

export const layer = Layer.effect(AgentLibrary, make);
