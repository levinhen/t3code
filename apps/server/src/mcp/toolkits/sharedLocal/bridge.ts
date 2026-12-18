// oxlint-disable effecttsgo/node-builtin-import -- invokes the host-owned Python bridge script via node:child_process.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

export interface BridgeResult {
  readonly output: string;
  readonly exitCode: number;
  readonly truncated: boolean;
}

export const bridgePath = (home: string) =>
  NodePath.join(home, ".t3", "shared", "mcp", "bridge.py");
export const registryPath = (home: string) =>
  NodePath.join(home, ".t3", "shared", "mcp", "registry.json");

export function invokeBridge(
  home: string,
  request: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
) {
  return new Promise<BridgeResult>((resolve, reject) => {
    const child = NodeChildProcess.execFile(
      "/usr/bin/python3",
      ["-I", bridgePath(home)],
      { cwd: home, signal, timeout: 240_000, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          reject(new Error("The local shared-tool bridge is unavailable or timed out."));
          return;
        }
        try {
          const value: unknown = JSON.parse(stdout);
          if (
            typeof value !== "object" ||
            value === null ||
            !("output" in value) ||
            typeof value.output !== "string" ||
            !("exitCode" in value) ||
            typeof value.exitCode !== "number" ||
            !("truncated" in value) ||
            typeof value.truncated !== "boolean"
          )
            throw new Error("Invalid bridge response");
          resolve({ output: value.output, exitCode: value.exitCode, truncated: value.truncated });
        } catch {
          reject(new Error("The local shared-tool bridge returned an invalid response."));
        }
      },
    );
    // A failed spawn can close the pipe before the write completes.
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(request));
  });
}
