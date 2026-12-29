import type { AgentLibrarySkill } from "@t3tools/contracts/agentLibrary";
import { describe, expect, it } from "vite-plus/test";

import { agentLibrarySkillSections } from "./agentLibrary.ts";

const skill = (directory: string, place: "library" | "disabled" | "provider") =>
  ({
    directory,
    name: directory,
    ...(place === "library" ? { libraryPath: `/lib/${directory}` } : {}),
    ...(place === "disabled" ? { disabledPath: `/off/${directory}` } : {}),
    folders: place === "provider" ? [{ driver: "claudeAgent", path: `/c/${directory}` }] : [],
    reach: [],
  }) as AgentLibrarySkill;

const rows = (entries: ReturnType<typeof agentLibrarySkillSections>["library"]) =>
  entries.map((entry) =>
    entry.kind === "skill"
      ? entry.skill.directory
      : `${entry.group.name}[${entry.skills.map((member) => member.directory).join(",")}]`,
  );

describe("agentLibrarySkillSections", () => {
  it("puts a group at its first member and keeps it whole once one member is in the library", () => {
    const sections = agentLibrarySkillSections({
      skills: [
        skill("alpha", "library"),
        skill("wecom-doc", "provider"),
        skill("wecom-mail", "disabled"),
        skill("zeta", "provider"),
      ],
      groups: [{ name: "wecom", skills: ["wecom-mail", "wecom-doc"] }],
    });
    expect(rows(sections.library)).toEqual(["alpha", "wecom[wecom-doc,wecom-mail]"]);
    expect(rows(sections.providerOnly)).toEqual(["zeta"]);
  });

  it("leaves a group in the provider section while none of it is in the library", () => {
    const grouped = agentLibrarySkillSections({
      skills: [skill("wecom-doc", "provider"), skill("wecom-mail", "provider")],
      groups: [{ name: "wecom", skills: ["wecom-doc", "wecom-mail"] }],
    });
    expect(grouped.library).toEqual([]);
    expect(rows(grouped.providerOnly)).toEqual(["wecom[wecom-doc,wecom-mail]"]);
  });
});
