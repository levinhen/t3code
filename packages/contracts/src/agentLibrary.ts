import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * The agent library: skills, shared instructions and MCP servers kept once and handed to each
 * provider in the form it reads natively. Skills live in `~/.agents/skills`, which Codex and
 * Cursor read themselves; Claude and Antigravity get a link in their own skills folder.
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

export const AgentLibrarySkills = Schema.Struct({
  libraryPath: TrimmedNonEmptyString,
  /** Providers whose folders exist on this machine; the rest are left alone. */
  installed: Schema.Array(AgentLibraryDriver),
  skills: Schema.Array(AgentLibrarySkill),
  extras: Schema.Array(AgentLibraryExtraSkill),
});
export type AgentLibrarySkills = typeof AgentLibrarySkills.Type;

export const AgentLibrarySkillsListInput = Schema.Struct({});
export type AgentLibrarySkillsListInput = typeof AgentLibrarySkillsListInput.Type;

export const AgentLibraryCollectSkillInput = Schema.Struct({
  driver: AgentLibraryDriver,
  directory: AgentLibrarySkillDirectory,
});
export type AgentLibraryCollectSkillInput = typeof AgentLibraryCollectSkillInput.Type;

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

export class AgentLibraryError extends Schema.TaggedError<AgentLibraryError>()(
  "AgentLibraryError",
  {
    /** `missing`: no such skill there. `taken`: the library already has the name. */
    reason: Schema.Literals(["missing", "taken", "filesystem", "settings"]),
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
