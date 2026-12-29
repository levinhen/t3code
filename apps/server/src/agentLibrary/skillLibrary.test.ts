import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { AgentLibraryDriver, AgentLibrarySkill, AgentLibrarySkillReach } from "@t3tools/contracts/agentLibrary";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as SkillLibrary from "./skillLibrary.ts";

const makeHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agent-library-" });
  const layout: SkillLibrary.SkillLibraryLayout = {
    library: path.join(home, ".agents", "skills"),
    disabled: path.join(home, ".agents", "skills-disabled"),
    trash: path.join(home, "state", "trash"),
    groups: path.join(home, ".agents", "skill-groups.json"),
    folders: {
      claudeAgent: [path.join(home, ".claude", "skills")],
      codex: [path.join(home, ".codex", "skills")],
      cursor: [path.join(home, ".cursor", "skills")],
      antigravity: [
        path.join(home, ".gemini", "config", "skills"),
        path.join(home, ".gemini", "antigravity-cli", "skills"),
      ],
    },
    installed: ["claudeAgent", "codex", "cursor", "antigravity"],
  };
  const writeSkill = (folder: string, directory: string, description = `${directory} skill`) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.join(folder, directory), { recursive: true });
      yield* fs.writeFileString(
        path.join(folder, directory, "SKILL.md"),
        `---\nname: ${directory}\ndescription: ${description}\n---\n\nBody\n`,
      );
    });
  return { fs, path, layout, writeSkill };
});

const NOW = DateTime.makeUnsafe("2026-12-07T10:00:00Z");

const reachOf = (row: AgentLibrarySkill) =>
  Object.fromEntries(row.reach.map((reach) => [reach.driver, reach])) as Record<
    AgentLibraryDriver,
    AgentLibrarySkillReach
  >;

it.layer(NodeServices.layer)("skillLibrary", (it) => {
  it.effect("reports who reaches each skill and links library skills to Claude and agy", () =>
    Effect.gen(function* () {
      const { fs, path, layout, writeSkill } = yield* makeHome;
      yield* writeSkill(layout.library, "shared");
      yield* writeSkill(layout.folders.claudeAgent[0]!, "claude-only");
      yield* writeSkill(layout.folders.codex[0]!, "codex-only");

      const before = yield* SkillLibrary.listSkills(layout, []);
      const shared = before.skills.find((skill) => skill.directory === "shared")!;
      assert.equal(shared.description, "shared skill");
      const sharedReach = reachOf(shared);
      assert.equal(sharedReach.codex.via, "library");
      assert.equal(sharedReach.cursor.via, "library");
      assert.equal(sharedReach.claudeAgent.link, "missing");
      assert.equal(sharedReach.antigravity.link, "missing");
      // Cursor also reads Claude's and Codex's folders.
      const claudeOnly = before.skills.find((skill) => skill.directory === "claude-only")!;
      assert.deepEqual(Object.keys(reachOf(claudeOnly)).toSorted(), ["claudeAgent", "cursor"]);

      yield* SkillLibrary.linkSkills(layout);
      const linkPath = path.join(layout.folders.claudeAgent[0]!, "shared");
      assert.equal(yield* fs.readLink(linkPath), path.join(layout.library, "shared"));
      const after = yield* SkillLibrary.listSkills(layout, []);
      const linked = reachOf(after.skills.find((skill) => skill.directory === "shared")!);
      assert.equal(linked.claudeAgent.link, undefined);
      assert.equal(linked.antigravity.link, undefined);
    }).pipe(Effect.scoped),
  );

  it.effect("never links over a provider's own skill of the same name", () =>
    Effect.gen(function* () {
      const { fs, path, layout, writeSkill } = yield* makeHome;
      yield* writeSkill(layout.library, "dup", "library copy");
      yield* writeSkill(layout.folders.claudeAgent[0]!, "dup", "claude copy");

      yield* SkillLibrary.linkSkills(layout);
      const claudeCopy = path.join(layout.folders.claudeAgent[0]!, "dup", "SKILL.md");
      assert.include(yield* fs.readFileString(claudeCopy), "claude copy");
      const row = (yield* SkillLibrary.listSkills(layout, [])).skills[0]!;
      assert.equal(reachOf(row).claudeAgent.via, "folder");
      assert.deepEqual(
        row.folders.map((folder) => folder.driver),
        ["claudeAgent"],
      );

      // Choosing Claude's copy keeps it in the library and trashes the library's.
      const { trashed } = yield* SkillLibrary.gatherSkill(layout, "dup", {
        hidden: [],
        now: NOW,
        prefer: "claudeAgent",
      });
      assert.include(
        yield* fs.readFileString(path.join(layout.library, "dup", "SKILL.md")),
        "claude copy",
      );
      assert.equal(trashed.length, 1);
      assert.include(yield* fs.readFileString(path.join(trashed[0]!, "SKILL.md")), "library copy");
      assert.equal(
        yield* fs.readLink(path.join(layout.folders.claudeAgent[0]!, "dup")),
        path.join(layout.library, "dup"),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("collects a provider's skill into the library and removes it to the trash", () =>
    Effect.gen(function* () {
      const { fs, path, layout, writeSkill } = yield* makeHome;
      yield* writeSkill(layout.folders.codex[0]!, "review");

      yield* SkillLibrary.gatherSkill(layout, "review", { hidden: [], now: NOW, prefer: "codex" });
      assert.isFalse(yield* fs.exists(path.join(layout.folders.codex[0]!, "review")));
      assert.isTrue(yield* fs.exists(path.join(layout.library, "review", "SKILL.md")));
      const row = (yield* SkillLibrary.listSkills(layout, [])).skills[0]!;
      assert.deepEqual(row.folders, []);
      assert.deepEqual(
        row.reach.map((reach) => [reach.driver, reach.via, reach.link ?? "ok"]),
        [
          ["claudeAgent", "library", "ok"],
          ["codex", "library", "ok"],
          ["cursor", "library", "ok"],
          ["antigravity", "library", "ok"],
        ],
      );

      const trashPath = yield* SkillLibrary.removeSkill(layout, "review", NOW);
      assert.isTrue(yield* fs.exists(path.join(trashPath, "SKILL.md")));
      assert.isFalse(yield* fs.exists(path.join(layout.library, "review")));
      const claudeLink = path.join(layout.folders.claudeAgent[0]!, "review");
      assert.isFalse(
        yield* fs.readLink(claudeLink).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ),
      );
      assert.deepEqual((yield* SkillLibrary.listSkills(layout, [])).skills, []);
    }).pipe(Effect.scoped),
  );

  it.effect("switching a skill off takes it from every provider until it's switched back on", () =>
    Effect.gen(function* () {
      const { fs, path, layout, writeSkill } = yield* makeHome;
      yield* writeSkill(layout.library, "grill");
      yield* SkillLibrary.linkSkills(layout);
      const claudeLink = path.join(layout.folders.claudeAgent[0]!, "grill");
      const linked = fs.readLink(claudeLink).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );

      yield* SkillLibrary.gatherSkill(layout, "grill", { hidden: [], now: NOW, enabled: false });
      assert.isFalse(yield* fs.exists(path.join(layout.library, "grill")));
      assert.isFalse(yield* linked);
      const off = (yield* SkillLibrary.listSkills(layout, [])).skills[0]!;
      assert.equal(off.disabledPath, path.join(layout.disabled, "grill"));
      assert.equal(off.libraryPath, undefined);
      assert.deepEqual(off.reach, []);

      yield* SkillLibrary.gatherSkill(layout, "grill", { hidden: [], now: NOW, enabled: true });
      assert.isFalse(yield* fs.exists(path.join(layout.disabled, "grill")));
      assert.isTrue(yield* linked);
      assert.equal((yield* SkillLibrary.listSkills(layout, [])).skills[0]!.reach.length, 4);
    }).pipe(Effect.scoped),
  );

  it.effect("collects every provider's skills, keeping Claude's copy and what's switched off", () =>
    Effect.gen(function* () {
      const { fs, path, layout, writeSkill } = yield* makeHome;
      yield* writeSkill(layout.folders.claudeAgent[0]!, "wecom", "claude copy");
      yield* writeSkill(layout.folders.codex[0]!, "wecom", "codex copy");
      yield* writeSkill(layout.folders.codex[0]!, "docx");
      yield* writeSkill(layout.library, "kept");

      const result = yield* SkillLibrary.collectAllSkills(layout, ["WeCom"], NOW);
      assert.equal(result.moved, 2);
      assert.deepEqual(result.names.toSorted(), ["docx", "wecom"]);
      assert.equal(result.trashed.length, 1);
      assert.include(
        yield* fs.readFileString(path.join(result.trashed[0]!, "SKILL.md")),
        "codex copy",
      );
      // Hidden by name before, so it waits switched off.
      assert.include(
        yield* fs.readFileString(path.join(layout.disabled, "wecom", "SKILL.md")),
        "claude copy",
      );
      assert.isFalse(yield* fs.exists(path.join(layout.folders.claudeAgent[0]!, "wecom")));
      assert.isTrue(yield* fs.exists(path.join(layout.library, "docx", "SKILL.md")));
      assert.equal(
        yield* fs.readLink(path.join(layout.folders.claudeAgent[0]!, "docx")),
        path.join(layout.library, "docx"),
      );
      const rows = (yield* SkillLibrary.listSkills(layout, [])).skills;
      assert.deepEqual(
        rows.map((row) => [row.directory, row.folders.length]),
        [
          ["docx", 0],
          ["kept", 0],
          ["wecom", 0],
        ],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("lists groups from the file and switches every member together", () =>
    Effect.gen(function* () {
      const { fs, path, layout, writeSkill } = yield* makeHome;
      yield* writeSkill(layout.library, "wecom-mail");
      yield* writeSkill(layout.folders.claudeAgent[0]!, "wecom-doc", "claude copy");
      yield* writeSkill(layout.folders.codex[0]!, "wecom-doc", "codex copy");
      yield* writeSkill(layout.library, "grill");
      yield* fs.writeFileString(
        layout.groups,
        JSON.stringify({
          groups: [
            { name: "wecom", description: "WeCom", skills: ["wecom-mail", "gone"] },
            { name: "other", skills: ["wecom-mail"] },
            { name: "wecom", skills: ["wecom-doc", "wecom-doc"], later: true },
          ],
        }),
      );

      // Missing skills, a skill already in a group and a group left empty drop out.
      assert.deepEqual((yield* SkillLibrary.listSkills(layout, [])).groups, [
        { name: "wecom", description: "WeCom", skills: ["wecom-mail", "wecom-doc"] },
      ]);

      const off = yield* SkillLibrary.setGroupEnabled(layout, "wecom", false, NOW);
      assert.deepEqual(off.names, ["wecom-mail", "wecom-doc"]);
      assert.equal(off.trashed.length, 1);
      assert.include(
        yield* fs.readFileString(path.join(off.trashed[0]!, "SKILL.md")),
        "codex copy",
      );
      assert.deepEqual(
        (yield* SkillLibrary.listSkills(layout, [])).skills.map((row) => [
          row.directory,
          row.libraryPath !== undefined,
          row.disabledPath !== undefined,
        ]),
        [
          ["grill", true, false],
          ["wecom-doc", false, true],
          ["wecom-mail", false, true],
        ],
      );

      yield* SkillLibrary.setGroupEnabled(layout, "wecom", true, NOW);
      assert.include(
        yield* fs.readFileString(path.join(layout.library, "wecom-doc", "SKILL.md")),
        "claude copy",
      );
      assert.isTrue(yield* fs.exists(path.join(layout.library, "wecom-mail")));
      assert.equal(
        yield* fs.readLink(path.join(layout.folders.claudeAgent[0]!, "wecom-mail")),
        path.join(layout.library, "wecom-mail"),
      );

      const missing = yield* Effect.flip(SkillLibrary.setGroupEnabled(layout, "nope", false, NOW));
      assert.equal(missing.reason, "missing");
      yield* fs.writeFileString(layout.groups, "{ not json");
      assert.deepEqual((yield* SkillLibrary.listSkills(layout, [])).groups, []);
    }).pipe(Effect.scoped),
  );

  it.effect("drops links left behind by a library skill removed outside T3", () =>
    Effect.gen(function* () {
      const { fs, path, layout, writeSkill } = yield* makeHome;
      yield* writeSkill(layout.library, "gone");
      yield* SkillLibrary.linkSkills(layout);
      yield* fs.remove(path.join(layout.library, "gone"), { recursive: true });

      yield* SkillLibrary.linkSkills(layout);
      const link = path.join(layout.folders.antigravity[0]!, "gone");
      assert.isFalse(
        yield* fs.readLink(link).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("lists plugin and built-in skills outside the managed folders separately", () =>
    Effect.gen(function* () {
      const { path, layout, writeSkill } = yield* makeHome;
      yield* writeSkill(layout.folders.codex[0]!, "mine");
      const list = yield* SkillLibrary.listSkills(layout, [
        {
          driver: "codex",
          enabled: true,
          skills: [
            {
              name: "mine",
              path: path.join(layout.folders.codex[0]!, "mine", "SKILL.md"),
              enabled: true,
            },
            {
              name: "imagegen",
              path: path.join(layout.folders.codex[0]!, ".system", "imagegen", "SKILL.md"),
              enabled: true,
            },
          ],
        } as never,
      ]);
      assert.deepEqual(
        list.extras.map((extra) => [extra.driver, extra.name]),
        [["codex", "imagegen"]],
      );
    }).pipe(Effect.scoped),
  );

  it("parses names and descriptions from frontmatter", () => {
    assert.deepEqual(
      SkillLibrary.parseSkillMeta("---\nname: x\ndescription: >\n  folded\n  text\n---\n"),
      { name: "x", description: "folded text" },
    );
    assert.deepEqual(SkillLibrary.parseSkillMeta("no frontmatter"), {});
  });
});
