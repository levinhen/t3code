import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as NativeMcpServers from "./nativeMcpServers.ts";

describe("native MCP configs", () => {
  it("reads each provider's format into T3's shape", () => {
    const claude = NativeMcpServers.nativeEntries(
      "claudeAgent",
      JSON.stringify({
        numStartups: 3,
        mcpServers: {
          Playwright: { command: "npx", args: ["@playwright/mcp@latest"], env: { TOKEN: "abc" } },
          events: { type: "sse", url: "https://example.com/sse" },
        },
      }),
    );
    assert.deepEqual(
      claude.map((entry) => NativeMcpServers.nativeTransport(entry.raw)),
      [
        {
          type: "stdio",
          command: "npx",
          args: ["@playwright/mcp@latest"],
          env: [{ name: "TOKEN", value: "abc", sensitive: true }],
        },
        undefined,
      ],
    );

    const codex = NativeMcpServers.nativeEntries(
      "codex",
      [
        'model = "gpt"',
        "[mcp_servers.github]",
        'url = "https://api.githubcopilot.com/mcp/"',
        'bearer_token_env_var = "GITHUB_TOKEN"',
        "enabled = false",
      ].join("\n"),
    );
    assert.equal(codex[0]?.enabled, false);
    assert.deepEqual(NativeMcpServers.nativeTransport(codex[0]?.raw), {
      type: "http",
      url: "https://api.githubcopilot.com/mcp/",
      headers: [{ name: "Authorization", value: "Bearer ${GITHUB_TOKEN}", sensitive: false }],
    });

    const cursor = NativeMcpServers.nativeEntries(
      "cursor",
      '{ // mine\n "mcpServers": { "linear": { "url": "https://mcp.linear.app/mcp", } } }',
    );
    assert.equal(cursor[0]?.name, "linear");

    const agy = NativeMcpServers.nativeEntries(
      "antigravity",
      JSON.stringify({ mcpServers: { maps: { serverUrl: "https://maps.example/mcp" } } }),
    );
    assert.equal(NativeMcpServers.nativeTransport(agy[0]?.raw)?.type, "http");
    assert.throws(() => NativeMcpServers.nativeEntries("antigravity", "{"));
  });

  it("makes a T3 name from a provider's server name", () => {
    assert.equal(NativeMcpServers.importNameOf("Playwright"), "playwright");
    assert.equal(NativeMcpServers.importNameOf("My Server.v2"), "my-server-v2");
    assert.equal(NativeMcpServers.importNameOf("t3-code"), undefined);
    assert.equal(NativeMcpServers.importNameOf("123"), undefined);
  });
});

it.layer(NodeServices.layer)("nativeMcpServers", (it) => {
  it.effect("imports a server, leaving it out of providers that already have it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-native-mcp-" });
      const layout: NativeMcpServers.NativeMcpLayout = {
        configs: {
          claudeAgent: path.join(home, ".claude.json"),
          codex: path.join(home, ".codex", "config.toml"),
          cursor: path.join(home, ".cursor", "mcp.json"),
          antigravity: path.join(home, ".gemini", "config", "mcp_config.json"),
        },
        copies: path.join(home, "t3", "mcp-copies.json"),
      };
      yield* fs.writeFileString(
        layout.configs.claudeAgent,
        JSON.stringify({ mcpServers: { Playwright: { command: "npx" } } }),
      );
      yield* fs.makeDirectory(path.dirname(layout.configs.cursor), { recursive: true });
      yield* fs.writeFileString(
        layout.configs.cursor,
        JSON.stringify({ mcpServers: { playwright: { command: "npx" } } }),
      );
      yield* fs.makeDirectory(path.dirname(layout.configs.antigravity), { recursive: true });
      yield* fs.writeFileString(layout.configs.antigravity, "not json");

      const configs = yield* NativeMcpServers.listNativeServers(layout, () => ({
        copies: { enabled: false, stale: false, skipped: [] },
        copied: new Set(),
      }));
      assert.deepEqual(
        configs.map((config) => [config.driver, config.state, config.servers.length]),
        [
          ["claudeAgent", "ok", 1],
          ["codex", "missing", 0],
          ["cursor", "ok", 1],
          ["antigravity", "unreadable", 0],
        ],
      );

      const imported = yield* NativeMcpServers.importConfig(
        layout,
        "claudeAgent",
        "Playwright",
        {},
      );
      assert.equal(imported.name, "playwright");
      assert.deepEqual(imported.disabledProviders, ["claudeAgent", "cursor"]);
      assert.deepEqual(imported.config.transport, {
        type: "stdio",
        command: "npx",
        args: [],
        env: [],
      });

      const taken = yield* Effect.flip(
        NativeMcpServers.importConfig(layout, "claudeAgent", "Playwright", { playwright: {} }),
      );
      assert.equal(taken.reason, "taken");
    }).pipe(Effect.scoped),
  );
});
