// @effect-diagnostics nodeBuiltinImport:off - Change detection needs bigint lstat (ns times, ctime), which FileSystem lacks.
import * as NodeCrypto from "node:crypto";
import type * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

const STAT_BATCH = 512;
// Two writes within one timestamp tick (2 s on FAT) leave the same stat data, so a file changed
// this recently could change again unseen. Totals that read one are not reused.
const RACY_MS = 3_000;
const CAPACITY = 2_048;

/** False only when no shared index sits beside the index, so it cannot be a split index. */
export const indexMayBeSplit = (indexPath: string) =>
  Effect.promise(() =>
    NodeFSP.readdir(NodePath.dirname(indexPath)).then(
      (names) => names.some((name) => name.startsWith("sharedindex.")),
      () => true,
    ),
  );

const lstatAll = (paths: ReadonlyArray<string>) =>
  Effect.tryPromise(async () => {
    const stats: Array<NodeFS.BigIntStats | undefined> = [];
    for (let start = 0; start < paths.length; start += STAT_BATCH) {
      const batch = await Promise.all(
        paths.slice(start, start + STAT_BATCH).map((target) =>
          NodeFSP.lstat(target, { bigint: true }).catch((error) => {
            if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return undefined;
            throw error;
          }),
        ),
      );
      stats.push(...batch);
    }
    return stats;
  });

/**
 * A digest of what Changes totals read: HEAD and the merge base (`key`), the index, the status
 * entries, and stat data of every changed tracked file and every untracked file. Null when a file
 * changed too recently to trust its stat data or cannot be read.
 */
export const fingerprintBranchTotals = Effect.fnUntraced(function* (input: {
  readonly cwd: string;
  readonly key: string;
  readonly indexPath: string;
  readonly status: string;
  readonly changedPaths: Iterable<string>;
  readonly untrackedFiles: ReadonlyArray<string>;
}) {
  // ls-files names a nested repository with a trailing slash; its count depends on its own HEAD.
  if (input.untrackedFiles.some((file) => file.endsWith("/"))) return null;
  // Status names an untracked folder with a trailing slash; untrackedFiles lists what is inside.
  const files = [
    ...new Set([
      ...[...input.changedPaths].filter((file) => !file.endsWith("/")),
      ...input.untrackedFiles,
    ]),
  ];
  const stats = yield* lstatAll([
    input.indexPath,
    ...files.map((file) => NodePath.resolve(input.cwd, file)),
  ]).pipe(Effect.orElseSucceed(() => null));
  if (stats === null) return null;
  const racyAfter = BigInt((yield* Clock.currentTimeMillis) - RACY_MS) * 1_000_000n;
  const [index, ...fileStats] = stats;
  if (index === undefined || index.mtimeNs >= racyAfter) return null;
  const hash = NodeCrypto.createHash("sha256").update(input.key).update("\0");
  // Git replaces the index by renaming a new file over it, so ino, size and mtime identify one.
  // Its ctime is left out: linking it into a temp index changes that.
  hash.update(`${index.ino}:${index.size}:${index.mtimeNs}\0`);
  const entries = input.status.split("\0").filter((record) => !record.startsWith("# "));
  hash.update(`${entries.length}\0`);
  for (const record of entries) hash.update(record).update("\0");
  hash.update(`${files.length}\0`);
  for (const [position, stat] of fileStats.entries()) {
    hash.update(files[position]!).update("\0");
    if (stat === undefined) {
      hash.update("-\0");
      continue;
    }
    if (stat.mtimeNs >= racyAfter || stat.ctimeNs >= racyAfter) return null;
    hash.update(`${stat.mode}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}\0`);
  }
  return hash.digest("hex");
});

/** The last totals computed per cwd, returned while their fingerprint still matches. */
export const makeBranchTotalsCache = <A>() => {
  const entries = new Map<string, { readonly fingerprint: string; readonly value: A }>();
  return {
    get: (cwd: string, fingerprint: string | null) => {
      const entry = entries.get(cwd);
      return fingerprint !== null && entry?.fingerprint === fingerprint ? entry.value : undefined;
    },
    set: (cwd: string, fingerprint: string | null, value: A) => {
      entries.delete(cwd);
      if (fingerprint === null) return;
      entries.set(cwd, { fingerprint, value });
      if (entries.size > CAPACITY) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
    },
  };
};
