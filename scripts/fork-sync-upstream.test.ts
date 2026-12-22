// oxlint-disable effecttsgo/node-builtin-import -- Merges real branches in a disposable git repository.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { expect, it } from "vite-plus/test";

it("settles additions and catalogs, and tags what is left with its fork feature", () => {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-sync-"));
  const env = {
    ...NodeProcess.env,
    GIT_CONFIG_GLOBAL: NodeOS.devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  const git = (...args: Array<string>) =>
    NodeChildProcess.execFileSync("git", args, { cwd, env, encoding: "utf8" });
  const write = (files: Record<string, string>) => {
    for (const [file, content] of Object.entries(files)) {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(cwd, file)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(cwd, file), content);
    }
  };
  const read = (file: string) => NodeFS.readFileSync(NodePath.join(cwd, file), "utf8");
  const json = (value: object) => `${JSON.stringify(value, null, 2)}\n`;
  const test = (name: string) => `\nit("${name}", () => {\n  run();\n});\n`;
  const en = "apps/web/src/i18n/translations/en.json";
  const zh = "apps/web/src/i18n/translations/zh.json";
  try {
    git("init", "-q", "-b", "main");
    write({
      // `vp fmt` refuses a folder outside a package.
      "package.json": "{}\n",
      "AGENTS.md": "base\n",
      "tests.ts": test("a").slice(1),
      "flow.ts": "export const step = 1;\n",
      "flow.slow.test.ts": "run(1);\n",
      [en]: json({ a: "A" }),
      [zh]: json({ a: "甲" }),
    });
    git("add", "-A");
    git("commit", "-qm", "base");
    git("checkout", "-qb", "upstream");
    write({
      "AGENTS.md": "upstream\n",
      "tests.ts": test("a").slice(1) + test("b"),
      "flow.ts": "export const step = 2;\n",
      "flow.slow.test.ts": "run(2);\n",
      [en]: json({ a: "A", u: "U", s: "S" }),
      [zh]: json({ a: "甲乙", u: "乙", s: "丁" }),
    });
    git("commit", "-qam", "upstream");
    git("checkout", "-q", "main");
    write({
      "scripts/fork-features.tsv":
        "feature\tdecision\tpaths\nSlow flow\tThe fork steps by 3.\tflow.ts gone.ts\nOther\tUnrelated.\tlib/\n",
      "AGENTS.md": "fork\n",
      "tests.ts": test("a").slice(1) + test("c"),
      "flow.ts": "export const step = 3;\n",
      "flow.slow.test.ts": "run(3);\n",
      [en]: json({ a: "A", f: ["F ", ["n"]], s: "S" }),
      [zh]: json({ a: "甲甲", f: "丙", s: "S" }),
    });
    git("add", "-A");
    git("commit", "-qm", "fork");

    const result = NodeChildProcess.spawnSync(
      NodeProcess.execPath,
      [NodePath.join(import.meta.dirname, "fork-sync-upstream.ts"), "upstream"],
      { cwd, env, encoding: "utf8" },
    );

    expect(result.status, result.stderr).toBe(0);
    // Each added test keeps its own closing line.
    expect(read("tests.ts")).toBe(test("a").slice(1) + test("c") + test("b"));
    expect(read("AGENTS.md")).toBe("fork\n");
    expect(result.stdout).toContain("  flow.ts (1 hunk)  [Slow flow]\n");
    expect(result.stdout).toContain("  flow.slow.test.ts (1 hunk)  [Slow flow]\n");
    expect(result.stdout).toContain("  Slow flow: The fork steps by 3.\n");
    expect(result.stdout).not.toContain("Unrelated.");
    expect(result.stdout).toContain("  Slow flow: gone.ts\n");
    expect(read("flow.ts")).toMatch(/^<{7} HEAD\n.*\n\|{7} .*\n.*\n={7}\n.*\n>{7} upstream\n$/u);
    expect(git("diff", "--name-only", "--diff-filter=U")).toBe("flow.slow.test.ts\nflow.ts\n");
    // Formatted like upstream's catalogs, not one array element per line.
    expect(read(en)).toContain('"f": ["F ", ["n"]]');
    // The fork's Chinese wins a key both changed, unless it is only the English seed.
    expect(read(zh)).toBe(json({ a: "甲甲", f: "丙", u: "乙", s: "丁" }));
  } finally {
    NodeFS.rmSync(cwd, { recursive: true, force: true });
  }
});
