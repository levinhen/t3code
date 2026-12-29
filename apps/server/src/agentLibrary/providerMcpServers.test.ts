import { describe, expect, it } from "@effect/vitest";
import { McpServerName, type McpServerConfig } from "@t3tools/contracts/agentTools";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";

import { agentTools } from "../mcp/resolveAgentTools.ts";
import { toolsForDriver } from "./providerMcpServers.ts";

const stdio = (command: string): McpServerConfig["transport"] => ({
  type: "stdio",
  command,
  args: [],
  env: [],
});

describe("toolsForDriver", () => {
  const tools = agentTools(
    [
      { name: McpServerName.make("github"), transport: stdio("gh-mcp") },
      { name: McpServerName.make("linear"), transport: stdio("linear-mcp") },
    ],
    ["grill-me"],
  );
  const settings = {
    mcpServers: {
      github: {
        enabled: true,
        disabledProviders: [ProviderDriverKind.make("codex")],
        transport: stdio("gh-mcp"),
      },
      linear: { enabled: true, transport: stdio("linear-mcp") },
    },
  };

  it("leaves a server out of the providers settings keep it from", () => {
    const codex = toolsForDriver(tools, settings, ProviderDriverKind.make("codex"));
    expect(codex.servers.map((server) => server.name)).toEqual(["linear"]);
    expect(codex.disabledSkills).toEqual(["grill-me"]);
    expect(codex.fingerprint).not.toBe(tools.fingerprint);
  });

  it("hands every other provider the same tools", () => {
    expect(toolsForDriver(tools, settings, ProviderDriverKind.make("claudeAgent"))).toBe(tools);
  });
});
