// @effect-diagnostics nodeBuiltinImport:off - A private directory shared with scripts/fork-desktop-install.sh.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// Files the Fork app shares with scripts/fork-desktop-install.sh; DesktopForkInstaller.ts acts on them.
const RESTORE_TTL_MS = 5 * 60 * 1_000;

const RestoreFile = Schema.fromJsonString(
  Schema.Struct({ url: Schema.String, expiresAt: Schema.Number }),
);
const decodeRestoreFile = Schema.decodeUnknownOption(RestoreFile);
const encodeRestoreFile = Schema.encodeSync(RestoreFile);

export const deployDirectory = (stateDir: string) => NodePath.join(stateDir, "fork-deploy");

// Matches apps/server/src/providerKeeper/hotSwapMcpDrain.ts.
const MAX_DRAIN_SOCKET_PATH = 100;

export const drainSocketPath = (stateDir: string, pid: number): string => {
  const name = `drain-${pid}.sock`;
  const inState = NodePath.join(stateDir, "provider-keeper", name);
  if (Buffer.byteLength(inState) <= MAX_DRAIN_SOCKET_PATH) return inState;
  const hash = NodeCrypto.createHash("sha256").update(stateDir).digest("hex").slice(0, 16);
  const inTmp = NodePath.join(NodeOS.tmpdir(), `t3-drain-${hash}-${pid}.sock`);
  if (Buffer.byteLength(inTmp) <= MAX_DRAIN_SOCKET_PATH) return inTmp;
  return NodePath.join("/tmp", `t3-d-${hash}-${pid}.sock`);
};

export const writeFileAtomic = (path: string, text: string) => {
  NodeFS.writeFileSync(`${path}.pending`, text, { mode: 0o600 });
  NodeFS.renameSync(`${path}.pending`, path);
};

export const readAndRemove = (path: string): string | undefined => {
  try {
    const text = NodeFS.readFileSync(path, "utf8");
    NodeFS.rmSync(path, { force: true });
    return text;
  } catch {
    return undefined;
  }
};

/** Remembers the page the main window shows, for the launch after an install quits the app. */
export const saveRestoreUrl = Effect.fn("desktop.forkDeploy.saveRestoreUrl")(function* (
  stateDir: string,
  url: string,
) {
  const now = yield* Clock.currentTimeMillis;
  yield* Effect.sync(() =>
    writeFileAtomic(
      NodePath.join(deployDirectory(stateDir), "restore.json"),
      encodeRestoreFile({ url, expiresAt: now + RESTORE_TTL_MS }),
    ),
  );
});

/** The page the main window showed when an install quit the app, taken once by the next launch. */
export const takeRestoreUrl = Effect.fn("desktop.forkDeploy.takeRestoreUrl")(function* (
  stateDir: string,
  origin: string,
) {
  const text = yield* Effect.sync(() =>
    readAndRemove(NodePath.join(deployDirectory(stateDir), "restore.json")),
  );
  const restore = text === undefined ? Option.none() : decodeRestoreFile(text);
  if (Option.isNone(restore) || (yield* Clock.currentTimeMillis) >= restore.value.expiresAt) {
    return Option.none<string>();
  }
  return restore.value.url.startsWith(`${origin}/`)
    ? Option.some(restore.value.url)
    : Option.none();
});
