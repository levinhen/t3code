import { describe, expect, it } from "vite-plus/test";

import {
  classifyToolActivity,
  dynamicToolSurface,
  dynamicToolTitle,
  mergeToolActivityData,
} from "./toolActivity.ts";

describe("toolActivity", () => {
  it("classifies from kind and toolName without sniffing titles", () => {
    expect(classifyToolActivity({ data: { kind: "read" } })).toBe("read");
    expect(classifyToolActivity({ data: { toolName: "Grep" } })).toBe("search");
    expect(classifyToolActivity({ data: { toolName: "Read" } })).toBe("read");
    for (const toolName of ["github.read_file", "mongodb.find", "mcp__github__read_file"]) {
      expect(classifyToolActivity({ data: { toolName } })).toBe("other");
    }
    expect(classifyToolActivity({ title: "Find", data: {} })).toBe("other");
  });

  it("classifies Claude search tools ahead of their broad file-read request kind", () => {
    for (const toolName of ["Glob", "Grep", "LS"]) {
      expect(classifyToolActivity({ requestKind: "file-read", data: { toolName } })).toBe("search");
    }
    expect(classifyToolActivity({ requestKind: "file-read", data: { toolName: "Read" } })).toBe(
      "read",
    );
  });

  it("keeps the previous rawInput when a later update is empty and replaces it otherwise", () => {
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: {}, kind: "read" }),
    ).toEqual({
      rawInput: { path: "src/a.ts" },
      kind: "read",
    });
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: { startLine: 4 } }),
    ).toEqual({ rawInput: { startLine: 4 } });
  });

  it("recognizes computer-use REPL calls before result metadata exists", () => {
    expect(dynamicToolSurface("cua_repl.js", {})).toBe("computer");
    for (const name of ["node_repl.js", "js"]) {
      expect(dynamicToolSurface(name, { code: "await sky.get_app_state(app);" })).toBe("computer");
      expect(dynamicToolSurface(name, { code: "const sky = await import('@oai/sky');" })).toBe(
        "computer",
      );
      expect(dynamicToolSurface(name, { code: "await fs.readFile(path);" })).toBeUndefined();
    }
    expect(dynamicToolSurface("github.js", { code: "await sky.click(app);" })).toBeUndefined();
  });

  it("names the operation a shared-tool call runs, whatever the provider calls the tool", () => {
    const query = { operation: "ci.log", arguments: { argv: ["oci-1", "-p", "001"] } };
    for (const name of [
      "t3-code.t3_shared_query",
      "mcp__t3-code__t3_shared_query",
      "Run mcp_t3-code_t3_shared_query",
      "t3_shared_query",
    ]) {
      expect(dynamicToolTitle(name, query)).toBe("Shared query: ci.log");
    }
    expect(
      dynamicToolTitle("mcp__t3-code__t3_shared_action", {
        operation: "remote.action",
        arguments: { server: "gongfeng-write", tool: "reply_merge_request_note", params: {} },
        reason: "reply",
      }),
    ).toBe("Shared action: remote.action · gongfeng-write/reply_merge_request_note");
    expect(
      dynamicToolTitle("t3-code.t3_shared_query", {
        operation: "remote.list",
        arguments: { server: "tapd" },
      }),
    ).toBe("Shared query: remote.list · tapd");
    expect(dynamicToolTitle("t3-code.t3_shared_tools", { query: "工蜂  创建 MR" })).toBe(
      "Shared tool catalog: 工蜂 创建 MR",
    );
    expect(dynamicToolTitle("t3-code.t3_shared_tools", {})).toBe("Shared tool catalog");
    expect(dynamicToolTitle("t3-code.t3_shared_query", {})).toBe("Shared query");
    expect(dynamicToolTitle("other.t3_shared_query", { operation: "ci.log" })).toBeUndefined();
  });
});
