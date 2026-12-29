import type { AgentLibraryDriver, AgentLibrarySkill, AgentLibrarySkillGroup, AgentLibrarySkillReach, AgentLibrarySkills } from "@t3tools/contracts/agentLibrary";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as Persistence from "../platform/persistence.ts";

/**
 * The environment's agent library: shared skills (what each provider reaches, and the moves and
 * links that change it), shared instructions, the MCP servers in each provider's own config, and
 * the plugins each provider installed.
 * Every change refreshes what it touched.
 */
export function createAgentLibraryEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | Persistence.EnvironmentCacheStore | R, E>,
) {
  const commandScheduler = createAtomCommandScheduler();
  const skills = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:agent-library:skills",
    tag: WS_METHODS.agentLibrarySkillsList,
  });
  const refreshSkills = (environmentId: Parameters<typeof skills>[0]["environmentId"]) =>
    skills({ environmentId, input: {} });
  const serialPerEnvironment = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };
  const skillCommand = <Tag extends SkillCommandTag>(label: string, tag: Tag) =>
    createEnvironmentRpcCommand(runtime, {
      label: `environment-data:agent-library:${label}`,
      tag,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSettled: (target, registry) =>
        Effect.sync(() => registry.refresh(refreshSkills(target.environmentId))),
    });
  const instructions = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:agent-library:instructions",
    tag: WS_METHODS.agentLibraryInstructionsGet,
  });
  const refreshInstructions = (
    environmentId: Parameters<typeof instructions>[0]["environmentId"],
  ) => instructions({ environmentId, input: {} });
  const instructionsCommand = <Tag extends InstructionsCommandTag>(label: string, tag: Tag) =>
    createEnvironmentRpcCommand(runtime, {
      label: `environment-data:agent-library:${label}`,
      tag,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSettled: (target, registry) =>
        Effect.sync(() => registry.refresh(refreshInstructions(target.environmentId))),
    });
  const nativeMcpServers = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:agent-library:native-mcp",
    tag: WS_METHODS.agentLibraryNativeMcpList,
  });
  const nativeMcpCommand = <Tag extends NativeMcpCommandTag>(label: string, tag: Tag) =>
    createEnvironmentRpcCommand(runtime, {
      label: `environment-data:agent-library:${label}`,
      tag,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSettled: (target, registry) =>
        Effect.sync(() =>
          registry.refresh(nativeMcpServers({ environmentId: target.environmentId, input: {} })),
        ),
    });
  const plugins = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:agent-library:plugins",
    tag: WS_METHODS.agentLibraryPluginsList,
  });
  return {
    skills,
    refreshSkills,
    collectSkill: skillCommand("collect-skill", WS_METHODS.agentLibrarySkillsCollect),
    collectAllSkills: skillCommand("collect-all-skills", WS_METHODS.agentLibrarySkillsCollectAll),
    setSkillEnabled: skillCommand("set-skill-enabled", WS_METHODS.agentLibrarySkillsSetEnabled),
    setSkillGroupEnabled: skillCommand(
      "set-skill-group-enabled",
      WS_METHODS.agentLibrarySkillsSetGroupEnabled,
    ),
    removeSkill: skillCommand("remove-skill", WS_METHODS.agentLibrarySkillsRemove),
    linkSkills: skillCommand("link-skills", WS_METHODS.agentLibrarySkillsLink),
    instructions,
    refreshInstructions,
    saveInstructions: instructionsCommand(
      "save-instructions",
      WS_METHODS.agentLibraryInstructionsSave,
    ),
    setInstructionsTarget: instructionsCommand(
      "set-instructions-target",
      WS_METHODS.agentLibraryInstructionsSetTarget,
    ),
    syncInstructions: instructionsCommand(
      "sync-instructions",
      WS_METHODS.agentLibraryInstructionsSync,
    ),
    nativeMcpServers,
    importMcpServer: nativeMcpCommand("import-mcp-server", WS_METHODS.agentLibraryNativeMcpImport),
    setNativeMcpCopies: nativeMcpCommand(
      "set-native-mcp-copies",
      WS_METHODS.agentLibraryNativeMcpSetCopies,
    ),
    syncNativeMcpCopies: nativeMcpCommand(
      "sync-native-mcp-copies",
      WS_METHODS.agentLibraryNativeMcpSyncCopies,
    ),
    plugins,
    // A plugin's skills come and go with its switch.
    setPluginEnabled: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:agent-library:set-plugin-enabled",
      tag: WS_METHODS.agentLibraryPluginsSetEnabled,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(plugins({ environmentId: target.environmentId, input: {} }));
          registry.refresh(refreshSkills(target.environmentId));
        }),
    }),
  };
}

type NativeMcpCommandTag =
  | typeof WS_METHODS.agentLibraryNativeMcpImport
  | typeof WS_METHODS.agentLibraryNativeMcpSetCopies
  | typeof WS_METHODS.agentLibraryNativeMcpSyncCopies;

type SkillCommandTag =
  | typeof WS_METHODS.agentLibrarySkillsCollect
  | typeof WS_METHODS.agentLibrarySkillsCollectAll
  | typeof WS_METHODS.agentLibrarySkillsSetEnabled
  | typeof WS_METHODS.agentLibrarySkillsSetGroupEnabled
  | typeof WS_METHODS.agentLibrarySkillsRemove
  | typeof WS_METHODS.agentLibrarySkillsLink;

type InstructionsCommandTag =
  | typeof WS_METHODS.agentLibraryInstructionsSave
  | typeof WS_METHODS.agentLibraryInstructionsSetTarget
  | typeof WS_METHODS.agentLibraryInstructionsSync;

/** One provider's reach for a skill, or undefined when it doesn't see it at all. */
export function agentLibrarySkillReach(
  skill: Pick<AgentLibrarySkill, "reach">,
  driver: AgentLibraryDriver,
): AgentLibrarySkillReach | undefined {
  return skill.reach.find((reach) => reach.driver === driver);
}

/** A row of the skills list: one skill, or a group of them with its members. */
export type AgentLibrarySkillEntry =
  | { readonly kind: "skill"; readonly skill: AgentLibrarySkill }
  | {
      readonly kind: "group";
      readonly group: AgentLibrarySkillGroup;
      readonly skills: ReadonlyArray<AgentLibrarySkill>;
    };

const inSkillFolder = (skill: AgentLibrarySkill) =>
  skill.libraryPath !== undefined || skill.disabledPath !== undefined;

/**
 * The library's rows and the rows still in a provider's own folder, in name order. A group takes
 * the place of its first member and stays whole, in the library once any member is there.
 */
export function agentLibrarySkillSections(data: Pick<AgentLibrarySkills, "skills" | "groups">) {
  const groupOf = new Map<string, AgentLibrarySkillGroup>();
  for (const group of data.groups ?? []) {
    for (const directory of group.skills) groupOf.set(directory, group);
  }
  const library: AgentLibrarySkillEntry[] = [];
  const providerOnly: AgentLibrarySkillEntry[] = [];
  const placed = new Set<AgentLibrarySkillGroup>();
  for (const skill of data.skills) {
    const group = groupOf.get(skill.directory);
    if (group === undefined) {
      (inSkillFolder(skill) ? library : providerOnly).push({ kind: "skill", skill });
      continue;
    }
    if (placed.has(group)) continue;
    placed.add(group);
    const skills = data.skills.filter((member) => groupOf.get(member.directory) === group);
    (skills.some(inSkillFolder) ? library : providerOnly).push({ kind: "group", group, skills });
  }
  return { library, providerOnly };
}

/** Library skills some provider can't see until the links are made. */
export function agentLibraryUnlinkedCount(skills: ReadonlyArray<AgentLibrarySkill>): number {
  return skills.filter((skill) => skill.reach.some((reach) => reach.link === "missing")).length;
}

/** Agent library errors in the UI language; anything else gets generic copy. */
export function agentLibraryFailureMessage(failure: unknown, resolve: M = mSource): string {
  if (typeof failure === "object" && failure !== null && "_tag" in failure) {
    if (failure._tag === "AgentLibraryError" && "reason" in failure) {
      const subject =
        "subject" in failure && typeof failure.subject === "string" ? failure.subject : "";
      switch (failure.reason) {
        case "missing":
          return resolve(msg`${{ subject }} is no longer there. Refresh and try again.`);
        case "taken":
          return resolve(
            msg`The library already has a skill named ${{ subject }}. Remove one of the two copies first.`,
          );
        case "tooLarge":
          return resolve(msg`${{ subject }} is too large to edit here.`);
        case "filesystem":
          return resolve(msg`Could not change ${{ subject }}. Check its permissions.`);
        case "settings":
          return resolve(msg("Could not read this environment's settings."));
        case "provider":
          return resolve(
            msg`${{ subject }} didn't respond. Check that it's set up, then try again.`,
          );
      }
    }
    if (
      failure._tag === "EnvironmentAuthorizationError" &&
      "message" in failure &&
      typeof failure.message === "string"
    ) {
      return failure.message;
    }
  }
  return resolve(msg("Something went wrong. Try again."));
}
