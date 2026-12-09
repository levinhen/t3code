import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as PluginLibrary from "./pluginLibrary.ts";

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-plugins-" });
  const claude = path.join(home, ".claude");
  const gemini = path.join(home, ".gemini");
  const layout: PluginLibrary.PluginLibraryLayout = {
    claudeAgent: {
      registry: path.join(claude, "plugins", "installed_plugins.json"),
      settings: path.join(claude, "settings.json"),
    },
    antigravity: {
      config: path.join(gemini, "config", "config.json"),
      folders: [
        path.join(gemini, "config", "plugins"),
        path.join(gemini, "antigravity", "builtin", "plugins"),
        path.join(gemini, "antigravity-cli", "builtin", "plugins"),
      ],
    },
    codex: {
      config: path.join(home, ".codex", "config.toml"),
      cache: path.join(home, ".codex", "plugins", "cache"),
    },
    installed: ["claudeAgent", "codex", "antigravity"],
  };
  const write = (file: string, value: unknown) =>
    fs
      .makeDirectory(path.dirname(file), { recursive: true })
      .pipe(Effect.andThen(fs.writeFileString(file, JSON.stringify(value, null, 2) + "\n")));

  const archive = path.join(claude, "plugins", "cache", "local", "archive", "0.1.0");
  yield* write(layout.claudeAgent.registry, {
    version: 2,
    plugins: {
      "archive@local": [{ scope: "user", installPath: archive, version: "0.1.0" }],
      "team@corp": [{ scope: "project", projectPath: "/work", installPath: "/elsewhere" }],
      "review@market": [{ scope: "user", installPath: path.join(claude, "plugins", "review") }],
      "lint@claude-plugins-official": [{ scope: "user", installPath: path.join(claude, "lint") }],
      "slack@claude-plugins-official": [{ scope: "user", installPath: path.join(claude, "slack") }],
    },
  });
  yield* write(path.join(claude, "lint", ".claude-plugin", "plugin.json"), {
    name: "lint",
    author: { name: "Anthropic" },
  });
  yield* write(path.join(claude, "slack", ".claude-plugin", "plugin.json"), {
    name: "slack",
    author: { name: "Slack" },
  });
  yield* write(path.join(archive, ".claude-plugin", "plugin.json"), {
    name: "archive",
    description: "Archives the work day",
  });
  yield* write(layout.claudeAgent.settings, {
    model: "opus",
    enabledPlugins: { "archive@local": true, "review@market": false },
  });

  yield* write(path.join(gemini, "config", "plugins", "usage-monitor", "plugin.json"), {
    name: "usage-monitor",
    displayName: "Usage Monitor",
    version: "1.5.0",
  });
  yield* fs.makeDirectory(path.join(gemini, "config", "plugins", "notes"), { recursive: true });
  for (const builtIn of layout.antigravity.folders.slice(1)) {
    yield* write(path.join(builtIn, "swarm", "plugin.json"), {
      name: "swarm",
      displayName: "Swarm",
    });
  }
  yield* write(layout.antigravity.config, {
    plugins: {
      swarm: { enabled: false },
      "usage-monitor": { enabled: true },
      devtools: { installedFrom: { marketplace: "antigravity-plugins-official" } },
    },
    userSettings: { theme: "dark" },
  });
  yield* write(path.join(gemini, "config", "plugins", "devtools", "plugin.json"), {
    name: "devtools",
  });
  return { fs, path, layout, archive };
});

describe("provider plugins", () => {
  it.effect("lists each provider's plugins with the skills they bring", () =>
    Effect.gen(function* () {
      const { path, layout, archive } = yield* setup;
      const pdfRoot = PluginLibrary.codexPluginRoot(
        path,
        layout.codex.cache,
        "pdf@openai-primary-runtime",
      );
      assert.equal(pdfRoot, path.join(layout.codex.cache, "openai-primary-runtime", "pdf"));
      const providers = yield* PluginLibrary.listPlugins(
        layout,
        [
          {
            driver: "claudeAgent",
            name: "archive:summarize",
            path: `${archive}/skills/a/SKILL.md`,
          },
          { driver: "codex", name: "pdf:pdf", path: `${pdfRoot}/1.0/skills/pdf/SKILL.md` },
          { driver: "claudeAgent", name: "mine", path: "/home/.claude/skills/mine/SKILL.md" },
        ],
        {
          state: "ok",
          plugins: [
            {
              plugin: { id: "pdf@openai-primary-runtime", name: "PDF", enabled: true },
              root: pdfRoot!,
            },
          ],
        },
      );

      assert.deepEqual(
        providers.map((provider) => [provider.driver, provider.state, provider.plugins]),
        [
          [
            "claudeAgent",
            "ok",
            [
              {
                id: "archive@local",
                name: "archive",
                description: "Archives the work day",
                version: "0.1.0",
                enabled: true,
                skills: ["archive:summarize"],
              },
              {
                id: "lint@claude-plugins-official",
                name: "lint",
                origin: "official",
                enabled: false,
                skills: [],
              },
              { id: "review@market", name: "review@market", enabled: false, skills: [] },
              { id: "slack@claude-plugins-official", name: "slack", enabled: false, skills: [] },
            ],
          ],
          [
            "codex",
            "ok",
            [{ id: "pdf@openai-primary-runtime", name: "PDF", enabled: true, skills: ["pdf:pdf"] }],
          ],
          [
            "antigravity",
            "ok",
            [
              { id: "devtools", name: "devtools", origin: "official", enabled: true, skills: [] },
              {
                id: "usage-monitor",
                name: "Usage Monitor",
                version: "1.5.0",
                enabled: true,
                skills: [],
              },
              { id: "swarm", name: "Swarm", origin: "builtIn", enabled: false, skills: [] },
            ],
          ],
        ],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("flips only the provider's own switch, keeping the rest of the file", () =>
    Effect.gen(function* () {
      const { fs, layout } = yield* setup;
      yield* PluginLibrary.setPluginEnabled(layout, "claudeAgent", "review@market", true);
      yield* PluginLibrary.setPluginEnabled(layout, "antigravity", "swarm", true);
      yield* PluginLibrary.setPluginEnabled(layout, "antigravity", "usage-monitor", false);

      const claude = JSON.parse(yield* fs.readFileString(layout.claudeAgent.settings));
      assert.deepEqual(claude, {
        model: "opus",
        enabledPlugins: { "archive@local": true, "review@market": true },
      });
      const gemini = JSON.parse(yield* fs.readFileString(layout.antigravity.config));
      assert.deepEqual(gemini, {
        plugins: {
          swarm: { enabled: true },
          "usage-monitor": { enabled: false },
          devtools: { installedFrom: { marketplace: "antigravity-plugins-official" } },
        },
        userSettings: { theme: "dark" },
      });

      const missing = yield* PluginLibrary.setPluginEnabled(
        layout,
        "claudeAgent",
        "team@corp",
        true,
      ).pipe(Effect.flip);
      assert.equal(missing.reason, "missing");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reports a broken settings file instead of overwriting it", () =>
    Effect.gen(function* () {
      const { fs, layout } = yield* setup;
      yield* fs.writeFileString(layout.antigravity.config, "{ not json");
      const listing = yield* PluginLibrary.listAntigravityPlugins(layout);
      assert.equal(listing.state, "unreadable");
      const failure = yield* PluginLibrary.setPluginEnabled(
        layout,
        "antigravity",
        "swarm",
        true,
      ).pipe(Effect.flip);
      assert.equal(failure.reason, "filesystem");
      assert.equal(yield* fs.readFileString(layout.antigravity.config), "{ not json");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
