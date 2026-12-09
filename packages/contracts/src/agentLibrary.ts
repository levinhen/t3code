import * as Schema from "effect/Schema";

import { McpServerName } from "./agentTools.ts";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Skills, shared instructions and MCP servers kept once and handed to each provider as it reads
 * them. Skills live in `~/.agents/skills` (Codex and Cursor read it; Claude and Antigravity get
 * links), switched-off ones in `~/.agents/skills-disabled`, which no provider reads. Shared
 * instructions in `~/.agents/AGENTS.md` are copied into each turned-on provider's own file.
 */

export const AGENT_LIBRARY_DRIVERS = ["claudeAgent", "codex", "cursor", "antigravity"] as const;
export const AgentLibraryDriver = Schema.Literals(AGENT_LIBRARY_DRIVERS);
export type AgentLibraryDriver = typeof AgentLibraryDriver.Type;

/** One folder name inside a skills folder: no separators, never `.` or `..`. */
export const AgentLibrarySkillDirectory = TrimmedNonEmptyString.check(
  Schema.isMaxLength(255),
  Schema.makeFilter((name: string) =>
    /[/\\\0]/.test(name) || name === "." || name === ".." ? "Not a skill folder name." : true,
  ),
);
export type AgentLibrarySkillDirectory = typeof AgentLibrarySkillDirectory.Type;

/**
 * How one provider reaches a skill. `library`: the shared library, directly or through its link.
 * `folder`: a copy in a provider's own skills folder (Cursor also reads Claude's and Codex's).
 */
export const AgentLibrarySkillReach = Schema.Struct({
  driver: AgentLibraryDriver,
  via: Schema.Literals(["library", "folder"]),
  path: TrimmedNonEmptyString,
  /** A library skill this provider doesn't see yet: no link, or a different skill holds the name. */
  link: Schema.optionalKey(Schema.Literals(["missing", "blocked"])),
});
export type AgentLibrarySkillReach = typeof AgentLibrarySkillReach.Type;

export const AgentLibrarySkill = Schema.Struct({
  /** The folder name; actions name a skill by it. */
  directory: AgentLibrarySkillDirectory,
  /** The name agents invoke it by, from its SKILL.md. */
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  /** Its folder in the shared library. */
  libraryPath: Schema.optionalKey(TrimmedNonEmptyString),
  /** Its folder among the switched-off skills, which no provider reads. */
  disabledPath: Schema.optionalKey(TrimmedNonEmptyString),
  /** Copies in providers' own skills folders, which can move into the library. */
  folders: Schema.Array(Schema.Struct({ driver: AgentLibraryDriver, path: TrimmedNonEmptyString })),
  reach: Schema.Array(AgentLibrarySkillReach),
});
export type AgentLibrarySkill = typeof AgentLibrarySkill.Type;

/** A skill a provider brings from a plugin or ships itself; listed, never managed. */
export const AgentLibraryExtraSkill = Schema.Struct({
  driver: AgentLibraryDriver,
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  path: TrimmedNonEmptyString,
});
export type AgentLibraryExtraSkill = typeof AgentLibraryExtraSkill.Type;

/**
 * Skills shown and switched together, as `~/.agents/skill-groups.json` lists them. Each skill keeps
 * its own folder and switch; the file only names the members, so anyone can add to it by hand.
 */
export const AgentLibrarySkillGroup = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  /** Folder names; ones with no skill behind them are left out. */
  skills: Schema.Array(AgentLibrarySkillDirectory),
});
export type AgentLibrarySkillGroup = typeof AgentLibrarySkillGroup.Type;

/** What `~/.agents/skill-groups.json` holds. */
export const AgentLibrarySkillGroupsFile = Schema.Struct({
  groups: Schema.Array(AgentLibrarySkillGroup),
});

export const AgentLibrarySkills = Schema.Struct({
  libraryPath: TrimmedNonEmptyString,
  disabledPath: TrimmedNonEmptyString,
  /** Providers whose folders exist on this machine; the rest are left alone. */
  installed: Schema.Array(AgentLibraryDriver),
  skills: Schema.Array(AgentLibrarySkill),
  extras: Schema.Array(AgentLibraryExtraSkill),
  /** A skill sits in at most one group. Absent from servers that predate groups. */
  groups: Schema.optionalKey(Schema.Array(AgentLibrarySkillGroup)),
});
export type AgentLibrarySkills = typeof AgentLibrarySkills.Type;

export const AgentLibrarySkillsListInput = Schema.Struct({});
export type AgentLibrarySkillsListInput = typeof AgentLibrarySkillsListInput.Type;

export const AgentLibraryCollectSkillInput = Schema.Struct({
  driver: AgentLibraryDriver,
  directory: AgentLibrarySkillDirectory,
});
export type AgentLibraryCollectSkillInput = typeof AgentLibraryCollectSkillInput.Type;

/** Other copies of the skill, moved to T3 Code's trash so one copy is left. */
export const AgentLibraryGatherSkillResult = Schema.Struct({
  trashed: Schema.Array(TrimmedNonEmptyString),
});
export type AgentLibraryGatherSkillResult = typeof AgentLibraryGatherSkillResult.Type;

/** On moves the skill into the library, off out to the switched-off folder; both for every provider. */
export const AgentLibrarySetSkillEnabledInput = Schema.Struct({
  directory: AgentLibrarySkillDirectory,
  enabled: Schema.Boolean,
});
export type AgentLibrarySetSkillEnabledInput = typeof AgentLibrarySetSkillEnabledInput.Type;

/** Switches every skill in the group, as its own switch would. */
export const AgentLibrarySetSkillGroupEnabledInput = Schema.Struct({
  group: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  enabled: Schema.Boolean,
});
export type AgentLibrarySetSkillGroupEnabledInput =
  typeof AgentLibrarySetSkillGroupEnabledInput.Type;

export const AgentLibraryCollectAllSkillsInput = Schema.Struct({});
export type AgentLibraryCollectAllSkillsInput = typeof AgentLibraryCollectAllSkillsInput.Type;

export const AgentLibraryCollectAllSkillsResult = Schema.Struct({
  /** Skills that moved out of a provider's own folder. */
  moved: Schema.Number,
  trashed: Schema.Array(TrimmedNonEmptyString),
});
export type AgentLibraryCollectAllSkillsResult = typeof AgentLibraryCollectAllSkillsResult.Type;

export const AgentLibraryRemoveSkillInput = Schema.Struct({
  directory: AgentLibrarySkillDirectory,
});
export type AgentLibraryRemoveSkillInput = typeof AgentLibraryRemoveSkillInput.Type;

export const AgentLibraryRemoveSkillResult = Schema.Struct({
  /** Where the folder went; moving it back restores the skill. */
  trashPath: TrimmedNonEmptyString,
});
export type AgentLibraryRemoveSkillResult = typeof AgentLibraryRemoveSkillResult.Type;

export const AgentLibraryLinkSkillsInput = Schema.Struct({});
export type AgentLibraryLinkSkillsInput = typeof AgentLibraryLinkSkillsInput.Type;

/** Longest shared instructions T3 Code edits; providers load them into every session. */
export const AGENT_LIBRARY_INSTRUCTIONS_MAX_LENGTH = 100_000;

/**
 * One provider's copy of the shared instructions, in the global instructions file it reads.
 * `off`: no T3 Code copy there. `stale`: the copy differs from the shared file.
 */
export const AgentLibraryInstructionsTarget = Schema.Struct({
  driver: AgentLibraryDriver,
  path: TrimmedNonEmptyString,
  state: Schema.Literals(["off", "synced", "stale"]),
});
export type AgentLibraryInstructionsTarget = typeof AgentLibraryInstructionsTarget.Type;

export const AgentLibraryInstructions = Schema.Struct({
  path: TrimmedNonEmptyString,
  content: Schema.String,
  installed: Schema.Array(AgentLibraryDriver),
  targets: Schema.Array(AgentLibraryInstructionsTarget),
});
export type AgentLibraryInstructions = typeof AgentLibraryInstructions.Type;

export const AgentLibraryInstructionsGetInput = Schema.Struct({});
export type AgentLibraryInstructionsGetInput = typeof AgentLibraryInstructionsGetInput.Type;

export const AgentLibrarySaveInstructionsInput = Schema.Struct({
  content: Schema.String.check(Schema.isMaxLength(AGENT_LIBRARY_INSTRUCTIONS_MAX_LENGTH)),
});
export type AgentLibrarySaveInstructionsInput = typeof AgentLibrarySaveInstructionsInput.Type;

export const AgentLibrarySetInstructionsTargetInput = Schema.Struct({
  driver: AgentLibraryDriver,
  enabled: Schema.Boolean,
});
export type AgentLibrarySetInstructionsTargetInput =
  typeof AgentLibrarySetInstructionsTargetInput.Type;

export const AgentLibrarySyncInstructionsInput = Schema.Struct({});
export type AgentLibrarySyncInstructionsInput = typeof AgentLibrarySyncInstructionsInput.Type;

/** A server in a provider's own MCP config, shown read-only; never its secret values. */
export const AgentLibraryNativeMcpServer = Schema.Struct({
  /** As the provider's config names it. */
  name: Schema.String,
  /** Its command line or URL. */
  summary: Schema.String,
  enabled: Schema.Boolean,
  /** The T3 name it imports as; absent when T3 can't run it (an SSE server, say). */
  importName: Schema.optionalKey(McpServerName),
  /** T3 Code wrote it there as a copy of its own server. */
  copied: Schema.Boolean,
});
export type AgentLibraryNativeMcpServer = typeof AgentLibraryNativeMcpServer.Type;

/**
 * A T3 server left out of a provider's config. `taken`: the provider has its own server by that
 * name. `variables`: its config can't name an environment variable the way the server does.
 * `oauth`: it signs in with an OAuth client that T3 Code holds.
 */
export const AgentLibraryNativeMcpSkip = Schema.Struct({
  name: Schema.String,
  reason: Schema.Literals(["taken", "variables", "oauth"]),
});
export type AgentLibraryNativeMcpSkip = typeof AgentLibraryNativeMcpSkip.Type;

/** Whether T3 Code copies its servers into a provider's own config. */
export const AgentLibraryNativeMcpCopies = Schema.Struct({
  enabled: Schema.Boolean,
  /** The copies there don't match T3's servers, such as after someone edited one. */
  stale: Schema.Boolean,
  skipped: Schema.Array(AgentLibraryNativeMcpSkip),
});
export type AgentLibraryNativeMcpCopies = typeof AgentLibraryNativeMcpCopies.Type;

export const AgentLibraryNativeMcpConfig = Schema.Struct({
  driver: AgentLibraryDriver,
  path: TrimmedNonEmptyString,
  /** `missing`: no config file, so no servers. `unreadable`: the file isn't valid. */
  state: Schema.Literals(["ok", "missing", "unreadable"]),
  servers: Schema.Array(AgentLibraryNativeMcpServer),
  copies: AgentLibraryNativeMcpCopies,
});
export type AgentLibraryNativeMcpConfig = typeof AgentLibraryNativeMcpConfig.Type;

export const AgentLibraryNativeMcpServers = Schema.Struct({
  configs: Schema.Array(AgentLibraryNativeMcpConfig),
});
export type AgentLibraryNativeMcpServers = typeof AgentLibraryNativeMcpServers.Type;

export const AgentLibraryNativeMcpListInput = Schema.Struct({});
export type AgentLibraryNativeMcpListInput = typeof AgentLibraryNativeMcpListInput.Type;

export const AgentLibraryImportMcpServerInput = Schema.Struct({
  driver: AgentLibraryDriver,
  name: Schema.String.check(Schema.isMaxLength(255)),
});
export type AgentLibraryImportMcpServerInput = typeof AgentLibraryImportMcpServerInput.Type;

export const AgentLibraryImportMcpServerResult = Schema.Struct({
  name: McpServerName,
  /** Providers that keep their own copy, so T3 doesn't add it to their sessions. */
  disabledProviders: Schema.Array(AgentLibraryDriver),
  /**
   * The server left the provider's config, which now holds T3 Code's copy instead. False when the
   * provider's entry has settings T3 Code can't carry or write back, so the provider keeps it.
   */
  moved: Schema.Boolean,
});
export type AgentLibraryImportMcpServerResult = typeof AgentLibraryImportMcpServerResult.Type;

export const AgentLibrarySetNativeMcpCopiesInput = Schema.Struct({
  driver: AgentLibraryDriver,
  enabled: Schema.Boolean,
});
export type AgentLibrarySetNativeMcpCopiesInput = typeof AgentLibrarySetNativeMcpCopiesInput.Type;

export const AgentLibrarySyncNativeMcpCopiesInput = Schema.Struct({});
export type AgentLibrarySyncNativeMcpCopiesInput = typeof AgentLibrarySyncNativeMcpCopiesInput.Type;

/** A plugin a provider installed itself; its switch is the provider's own setting. */
export const AgentLibraryPlugin = Schema.Struct({
  /** As the provider's settings name it, such as `name@marketplace`. */
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  /** `builtIn`: ships with the provider. `official`: made by the provider's vendor. */
  origin: Schema.optionalKey(Schema.Literals(["builtIn", "official"])),
  enabled: Schema.Boolean,
  /** Skills the provider loads from it now; none while it's off. */
  skills: Schema.Array(TrimmedNonEmptyString),
});
export type AgentLibraryPlugin = typeof AgentLibraryPlugin.Type;

export const AgentLibraryPluginProvider = Schema.Struct({
  driver: AgentLibraryDriver,
  /** The file holding the switches. */
  path: TrimmedNonEmptyString,
  /** `unreadable`: the file isn't valid, or the provider didn't answer. */
  state: Schema.Literals(["ok", "unreadable"]),
  plugins: Schema.Array(AgentLibraryPlugin),
});
export type AgentLibraryPluginProvider = typeof AgentLibraryPluginProvider.Type;

export const AgentLibraryPlugins = Schema.Struct({
  providers: Schema.Array(AgentLibraryPluginProvider),
});
export type AgentLibraryPlugins = typeof AgentLibraryPlugins.Type;

export const AgentLibraryPluginsListInput = Schema.Struct({});
export type AgentLibraryPluginsListInput = typeof AgentLibraryPluginsListInput.Type;

export const AgentLibrarySetPluginEnabledInput = Schema.Struct({
  driver: AgentLibraryDriver,
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  enabled: Schema.Boolean,
});
export type AgentLibrarySetPluginEnabledInput = typeof AgentLibrarySetPluginEnabledInput.Type;

export class AgentLibraryError extends Schema.TaggedError<AgentLibraryError>()(
  "AgentLibraryError",
  {
    /**
     * `missing`: no such skill or provider there. `taken`: the library already has the name.
     * `tooLarge`: an instructions file past what T3 Code edits. `provider`: the provider didn't answer.
     */
    reason: Schema.Literals(["missing", "taken", "tooLarge", "filesystem", "settings", "provider"]),
    /** The skill folder or file the failure is about, for the client's message. */
    subject: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    const subject = this.subject === undefined ? "" : ` (${this.subject})`;
    return `Agent library ${this.reason} error${subject}.`;
  }
}
