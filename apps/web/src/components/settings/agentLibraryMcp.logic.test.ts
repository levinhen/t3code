import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  EMPTY_MCP_SERVER_DRAFT,
  mcpServerConfigFromDraft,
  mcpServerDraftFromConfig,
  mcpServerDraftProblem,
} from "./agentLibraryMcp.logic";

const github: McpServerConfig = {
  enabled: false,
  disabledProviders: [ProviderDriverKind.make("codex"), ProviderDriverKind.make("opencode")],
  transport: {
    type: "http",
    url: "https://api.githubcopilot.com/mcp/",
    headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
    oauth: { clientId: "client" },
  },
};

describe("MCP server drafts", () => {
  it("saves an untouched secret back empty, so the server keeps it", () => {
    const draft = mcpServerDraftFromConfig("github", github);
    expect(mcpServerConfigFromDraft(draft, github)).toEqual(github);
  });

  it("moves a renamed secret and keeps what the form doesn't show", () => {
    const draft = mcpServerDraftFromConfig("github", github);
    const renamed = {
      ...draft,
      variables: draft.variables.map((variable) => ({ ...variable, name: "X-Token" })),
      disabledProviders: [],
    };
    const config = mcpServerConfigFromDraft(renamed, github);
    expect(config.enabled).toBe(false);
    expect(config.disabledProviders).toEqual(["opencode"]);
    expect(config.transport).toEqual({
      type: "http",
      url: "https://api.githubcopilot.com/mcp/",
      headers: [
        {
          name: "X-Token",
          value: "",
          sensitive: true,
          valueRedacted: true,
          storedAs: { server: "github", variable: "Authorization" },
        },
      ],
      oauth: { clientId: "client" },
    });
  });

  it("turns a command draft into one argument per line", () => {
    const config = mcpServerConfigFromDraft({
      ...EMPTY_MCP_SERVER_DRAFT,
      name: "playwright",
      command: " npx ",
      args: "-y\n\n@playwright/mcp@latest\n",
    });
    expect(config).toEqual({
      enabled: true,
      transport: { type: "stdio", command: "npx", args: ["-y", "@playwright/mcp@latest"], env: [] },
    });
  });

  it("names the first problem in a draft", () => {
    expect(mcpServerDraftProblem(EMPTY_MCP_SERVER_DRAFT, [])).toBe("name");
    const named = { ...EMPTY_MCP_SERVER_DRAFT, name: "github" };
    expect(mcpServerDraftProblem(named, ["github"])).toBe("taken");
    expect(mcpServerDraftProblem(named, [])).toBe("command");
    expect(mcpServerDraftProblem({ ...named, kind: "http", url: "example.com" }, [])).toBe("url");
    expect(mcpServerDraftProblem({ ...named, command: "gh-mcp" }, [])).toBeUndefined();
  });
});
