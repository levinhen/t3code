// @effect-diagnostics nodeBuiltinImport:off - Merges real branches in a disposable git repository.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { expect, it } from "vite-plus/test";

it("settles additions, kept lines and catalogs, and leaves real conflicts marked", () => {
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
      "AGENTS.md": "base\n",
      "tests.ts": test("a").slice(1),
      "config.ts": 'export const mode = "plain";\n',
      "flow.ts": "export const step = 1;\n",
      [en]: json({ a: "A" }),
      [zh]: json({ a: "甲" }),
    });
    git("add", "-A");
    git("commit", "-qm", "base");
    git("checkout", "-qb", "upstream");
    write({
      "AGENTS.md": "upstream\n",
      "tests.ts": test("a").slice(1) + test("b"),
      "config.ts": 'export const mode = "plain.";\n',
      "flow.ts": "export const step = 2;\n",
      [en]: json({ a: "A", u: "U", s: "S" }),
      [zh]: json({ a: "甲乙", u: "乙", s: "丁" }),
    });
    git("commit", "-qam", "upstream");
    git("checkout", "-q", "main");
    write({
      "scripts/fork-keep.json": json([
        { path: "AGENTS.md", why: "fork's own guide" },
        { path: "config.ts", line: 'mode = "fork"', why: "fork's own mode" },
        { path: "config.ts", line: "removed since", why: "stale" },
      ]),
      "AGENTS.md": "fork\n",
      "tests.ts": test("a").slice(1) + test("c"),
      "config.ts": 'export const mode = "fork";\n',
      "flow.ts": "export const step = 3;\n",
      [en]: json({ a: "A", f: "F", s: "S" }),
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
    expect(read("config.ts")).toBe('export const mode = "fork";\n');
    expect(result.stdout).toContain("config.ts: removed since");
    expect(read("flow.ts")).toMatch(/^<{7} HEAD\n.*\n\|{7} .*\n.*\n={7}\n.*\n>{7} upstream\n$/u);
    expect(git("diff", "--name-only", "--diff-filter=U")).toBe("flow.ts\n");
    // The fork's Chinese wins a key both changed, unless it is only the English seed.
    expect(read(zh)).toBe(json({ a: "甲甲", f: "丙", u: "乙", s: "丁" }));
  } finally {
    NodeFS.rmSync(cwd, { recursive: true, force: true });
  }
});
