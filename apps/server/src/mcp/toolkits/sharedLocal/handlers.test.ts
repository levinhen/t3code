// @effect-diagnostics nodeBuiltinImport:off -- tests create temporary bridge scripts on disk.
import { afterEach, describe, expect, it } from "vite-plus/test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { invokeBridge } from "./handlers.ts";

describe("host-owned shared tool bridge", () => {
  const homes: Array<string> = [];

  afterEach(async () => {
    await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
  });

  async function homeWith(source: string) {
    const home = await mkdtemp(join(tmpdir(), "t3-shared-bridge-"));
    homes.push(home);
    const dir = join(home, ".t3", "shared", "mcp");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "bridge.py"), source);
    return home;
  }

  it("delivers arguments through stdin and returns the bridge's bounded response", async () => {
    const home = await homeWith(
      'import json,sys\nreq=json.load(sys.stdin)\nprint(json.dumps({"output": req["input"]["value"],"exitCode": 0,"truncated": False}))\n',
    );
    const value = 'argument with spaces; $HOME "quotes"';
    await expect(
      invokeBridge(home, { input: { value } }, new AbortController().signal),
    ).resolves.toEqual({ output: value, exitCode: 0, truncated: false });
  });

  it("does not reflect stderr or malformed output into a tool failure", async () => {
    const home = await homeWith(
      'import sys\nprint("private stderr",file=sys.stderr)\nprint("invalid JSON")\n',
    );
    await expect(invokeBridge(home, {}, new AbortController().signal)).rejects.toThrow(
      "invalid response",
    );
  });
});
