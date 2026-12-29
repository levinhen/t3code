import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as NativeMcpCopies from "./nativeMcpCopies.ts";
import * as NativeMcpServers from "./nativeMcpServers.ts";

const github: McpServerConfig = {
  enabled: true,
  transport: {
    type: "http",
    url: "https://api.githubcopilot.com/mcp/",
    headers: [
      { name: "Authorization", value: "Bearer ${GITHUB_TOKEN}", sensitive: false },
      { name: "X-Team", value: "core", sensitive: false },
    ],
  },
};

const playwright = (args: ReadonlyArray<string>): McpServerConfig => ({
  enabled: true,
  transport: {
    type: "stdio",
    command: "npx",
    args,
    env: [{ name: "API_KEY", value: "secret-value", sensitive: true }],
  },
});

describe("MCP server copies", () => {
  it("writes each server the way each provider reads it", () => {
    assert.deepEqual(NativeMcpCopies.nativeCopyOf("claudeAgent", github), {
      type: "http",
      url: "https://api.githubcopilot.com/mcp/",
      headers: { Authorization: "Bearer ${GITHUB_TOKEN}", "X-Team": "core" },
    });
    assert.deepEqual(NativeMcpCopies.nativeCopyOf("cursor", github), {
      url: "https://api.githubcopilot.com/mcp/",
      headers: { Authorization: "Bearer ${env:GITHUB_TOKEN}", "X-Team": "core" },
    });
    assert.deepEqual(NativeMcpCopies.nativeCopyOf("codex", github), {
      url: "https://api.githubcopilot.com/mcp/",
      bearer_token_env_var: "GITHUB_TOKEN",
      http_headers: { "X-Team": "core" },
    });
    assert.equal(NativeMcpCopies.nativeCopyOf("antigravity", github), "variables");
    assert.deepEqual(NativeMcpCopies.nativeCopyOf("antigravity", playwright(["@playwright/mcp"])), {
      command: "npx",
      args: ["@playwright/mcp"],
      env: { API_KEY: "secret-value" },
    });

    const defaulted: McpServerConfig = {
      enabled: true,
      transport: {
        type: "stdio",
        command: "run-mcp",
        args: [],
        env: [
          { name: "TOKEN", value: "${TOKEN}", sensitive: false },
          { name: "REGION", value: "${REGION:-us}", sensitive: false },
        ],
      },
    };
    assert.deepEqual(NativeMcpCopies.nativeCopyOf("claudeAgent", defaulted), {
      type: "stdio",
      command: "run-mcp",
      env: { TOKEN: "${TOKEN}", REGION: "${REGION:-us}" },
    });
    assert.equal(NativeMcpCopies.nativeCopyOf("cursor", defaulted), "variables");
    assert.equal(NativeMcpCopies.nativeCopyOf("codex", defaulted), "variables");

    const oauth: McpServerConfig = {
      enabled: true,
      transport: {
        type: "http",
        url: "https://mail.example/mcp",
        headers: [],
        oauth: { clientId: "c" },
      },
    };
    assert.equal(NativeMcpCopies.nativeCopyOf("claudeAgent", oauth), "oauth");
  });

  it("cuts a provider's own server out of its config and nothing else", () => {
    const codex = [
      'model = "gpt"',
      "",
      "[mcp_servers.repl]",
      'command = "repl"',
      "",
      "[mcp_servers.repl.env]",
      'HOME_DIR = "/x"',
      "",
      '[mcp_servers."other"]',
      'command = "other"',
      "",
      "[plugins.x]",
      "enabled = true",
      "",
    ].join("\n");
    assert.equal(
      NativeMcpCopies.withoutNativeServer("codex", codex, "repl"),
      [
        'model = "gpt"',
        "",
        '[mcp_servers."other"]',
        'command = "other"',
        "",
        "[plugins.x]",
        "enabled = true",
        "",
      ].join("\n"),
    );
    // Written inline under [mcp_servers], the server has no header to cut at.
    const inline = '[mcp_servers]\nrepl = { command = "repl" }\n';
    assert.equal(NativeMcpCopies.withoutNativeServer("codex", inline, "repl"), undefined);

    const claude =
      '{\n  "numStartups": 3,\n  "mcpServers": {\n    "repl": { "command": "repl" }\n  }\n}\n';
    const cut = NativeMcpCopies.withoutNativeServer("claudeAgent", claude, "repl")!;
    assert.deepEqual(JSON.parse(cut), { numStartups: 3, mcpServers: {} });
  });

  it("takes over only a server whose every setting it carries back", () => {
    const repl = playwright([]);
    const plain =
      '[mcp_servers.repl]\ncommand = "npx"\n\n[mcp_servers.repl.env]\nAPI_KEY = "secret-value"\n';
    assert.isTrue(NativeMcpCopies.canTakeOver("codex", plain, "repl", repl));
    const timed = plain.replace('command = "npx"', 'command = "npx"\nstartup_timeout_sec = 120');
    assert.isFalse(NativeMcpCopies.canTakeOver("codex", timed, "repl", repl));
    // Antigravity can't name `${GITHUB_TOKEN}`, so it would lose the server.
    const agy = JSON.stringify({
      mcpServers: {
        github: { serverUrl: github.transport.type === "http" ? github.transport.url : "" },
      },
    });
    assert.isFalse(NativeMcpCopies.canTakeOver("antigravity", agy, "github", github));
  });

  it("reads back a Codex copy as the server it came from", () => {
    const copy = NativeMcpCopies.nativeCopyOf("codex", github);
    assert.notEqual(typeof copy, "string");
    const text = NativeMcpCopies.renderCodexBlock({ github: copy as Record<string, unknown> });
    const [entry] = NativeMcpServers.nativeEntries("codex", text);
    assert.isTrue(NativeMcpCopies.sameServers(entry?.raw, copy));
    assert.deepEqual(NativeMcpServers.nativeTransport(entry?.raw), {
      type: "http",
      url: "https://api.githubcopilot.com/mcp/",
      headers: [
        { name: "X-Team", value: "core", sensitive: true },
        { name: "Authorization", value: "Bearer ${GITHUB_TOKEN}", sensitive: false },
      ],
    });
  });
});

it.layer(NodeServices.layer)("syncCopies", (it) => {
  it.effect("copies T3's servers in and out, never touching the provider's own", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcp-copies-" });
      const layout: NativeMcpServers.NativeMcpLayout = {
        configs: {
          claudeAgent: path.join(home, ".claude.json"),
          codex: path.join(home, ".codex", "config.toml"),
          cursor: path.join(home, ".cursor", "mcp.json"),
          antigravity: path.join(home, ".gemini", "config", "mcp_config.json"),
        },
        copies: path.join(home, "t3", "mcp-copies.json"),
      };
      const claudeOwn = { type: "http", url: "https://mine.example/mcp" };
      yield* fs.writeFileString(
        layout.configs.claudeAgent,
        JSON.stringify({ numStartups: 3, mcpServers: { github: claudeOwn } }, null, 2),
      );
      const codexText = '# my config\nmodel = "gpt"\n\n[profiles.fast]\nmodel = "mini"\n';
      yield* fs.makeDirectory(path.dirname(layout.configs.codex), { recursive: true });
      yield* fs.writeFileString(layout.configs.codex, codexText);
      const read = (file: string) => fs.readFileString(file);
      const claudeServers = Effect.map(read(layout.configs.claudeAgent), (text) =>
        NativeMcpServers.serversByName(NativeMcpServers.nativeEntries("claudeAgent", text)),
      );

      let servers: ServerSettings["mcpServers"] = {
        github,
        playwright: playwright(["@playwright/mcp"]),
      };
      // Off by default: nothing is written.
      yield* NativeMcpCopies.syncCopies(layout, servers, "claudeAgent", "keep");
      assert.isFalse(yield* fs.exists(layout.copies));

      yield* NativeMcpCopies.syncCopies(layout, servers, "claudeAgent", "on");
      let claude = yield* claudeServers;
      assert.deepEqual(claude.github, claudeOwn);
      assert.deepEqual(claude.playwright, {
        type: "stdio",
        command: "npx",
        args: ["@playwright/mcp"],
        env: { API_KEY: "secret-value" },
      });
      assert.include(yield* read(layout.configs.claudeAgent), '"numStartups": 3');
      let ledger = yield* NativeMcpCopies.readLedger(layout.copies);
      const state = NativeMcpCopies.copiesState(
        ledger.claudeAgent,
        NativeMcpCopies.desiredCopies("claudeAgent", servers),
        claude,
      );
      assert.deepEqual(state.copies, {
        enabled: true,
        stale: false,
        skipped: [{ name: "github", reason: "taken" }],
      });
      assert.deepEqual([...state.copied], ["playwright"]);

      servers = { github, playwright: playwright(["@playwright/mcp", "--headless"]) };
      yield* NativeMcpCopies.syncCopies(layout, servers, "claudeAgent", "keep");
      claude = yield* claudeServers;
      assert.deepEqual((claude.playwright as { args: unknown }).args, [
        "@playwright/mcp",
        "--headless",
      ]);

      servers = { github };
      yield* NativeMcpCopies.syncCopies(layout, servers, "claudeAgent", "keep");
      claude = yield* claudeServers;
      assert.deepEqual(Object.keys(claude), ["github"]);

      servers = { github, playwright: playwright([]) };
      yield* NativeMcpCopies.syncCopies(layout, servers, "codex", "on");
      const codexCopied = yield* read(layout.configs.codex);
      assert.isTrue(codexCopied.startsWith(codexText));
      assert.deepEqual(
        Object.keys(
          NativeMcpServers.serversByName(NativeMcpServers.nativeEntries("codex", codexCopied)),
        ),
        ["github", "playwright"],
      );
      yield* NativeMcpCopies.syncCopies(layout, servers, "codex", "off");
      assert.equal(yield* read(layout.configs.codex), codexText);

      ledger = yield* NativeMcpCopies.readLedger(layout.copies);
      assert.deepEqual(Object.keys(ledger), ["claudeAgent"]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps comments in Cursor's config and marks a hand-edited copy stale", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcp-copies-" });
      const cursor = path.join(home, ".cursor", "mcp.json");
      const layout: NativeMcpServers.NativeMcpLayout = {
        configs: {
          claudeAgent: path.join(home, ".claude.json"),
          codex: path.join(home, ".codex", "config.toml"),
          cursor,
          antigravity: path.join(home, ".gemini", "config", "mcp_config.json"),
        },
        copies: path.join(home, "t3", "mcp-copies.json"),
      };
      yield* fs.makeDirectory(path.dirname(cursor), { recursive: true });
      yield* fs.writeFileString(cursor, '{\n  // mine\n  "mcpServers": {}\n}\n');
      const servers = { playwright: playwright(["@playwright/mcp"]) };

      yield* NativeMcpCopies.syncCopies(layout, servers, "cursor", "on");
      const written = yield* fs.readFileString(cursor);
      assert.include(written, "// mine");

      yield* fs.writeFileString(cursor, written.replace("@playwright/mcp", "@playwright/mcp@1"));
      const natives = NativeMcpServers.serversByName(
        NativeMcpServers.nativeEntries("cursor", yield* fs.readFileString(cursor)),
      );
      const ledger = yield* NativeMcpCopies.readLedger(layout.copies);
      assert.isTrue(
        NativeMcpCopies.copiesState(
          ledger.cursor,
          NativeMcpCopies.desiredCopies("cursor", servers),
          natives,
        ).copies.stale,
      );

      yield* NativeMcpCopies.syncCopies(layout, servers, "cursor", "keep");
      assert.equal(yield* fs.readFileString(cursor), written);
      yield* NativeMcpCopies.syncCopies(layout, servers, "cursor", "off");
      assert.equal(yield* fs.readFileString(cursor), '{\n  // mine\n  "mcpServers": {}\n}\n');
    }).pipe(Effect.scoped),
  );
});
