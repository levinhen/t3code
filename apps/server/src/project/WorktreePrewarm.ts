// oxlint-disable effecttsgo/node-builtin-import -- copy-on-write copies and bulk lstat need node:fs.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectScript, ProjectScriptPrewarm } from "@t3tools/contracts/project";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { prewarmProjectScript, resolveProjectScripts } from "@t3tools/shared/projectScripts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import type { ProjectCommandsNow } from "../workspace/TaskFolders.ts";
import type * as WorktreeSetupTracker from "./WorktreeSetupTracker.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { makeRemoveTreeOffThread } from "../vcs/removeTreeOffThread.ts";
import { unsetInheritedRepositoryEnv } from "../vcs/VcsProcess.ts";

// Part of every key, so a change to how snapshots are made or read retires all older ones.
const FORMAT = 1;
const KEEP_SNAPSHOTS = 4;
const COMMAND_TIMEOUT = "60 minutes";
const MAX_LIST_BYTES = 256 * 1024 * 1024;
// Keep bulk fs work below Node's default 4 libuv threads so server I/O stays responsive.
const FILE_CONCURRENCY = 2;
const LINE_REPORT_MS = 1000;
const LOCK_RETRY = "1 second";
// In the worktree's own Git folder, which moves with it: the key of the snapshot it holds.
const READY_MARKER = "t3-prewarm-ready";
// The template's own Git runs no hooks and fetches no LFS objects; generators read sources only.
const TEMPLATE_GIT = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "submodule.recurse=false",
  "-c",
  "advice.detachedHead=false",
];

export class WorktreePrewarmError extends Schema.TaggedError<WorktreePrewarmError>()(
  "WorktreePrewarmError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

interface Manifest {
  readonly format: number;
  readonly key: string;
  readonly commit: string;
  readonly createdAt: string;
  /** Path, size, and mtime in ms of each file as stored in the snapshot. */
  readonly files: ReadonlyArray<readonly [string, number, number]>;
}

export interface PrewarmProject {
  readonly id: ProjectId;
  readonly workspaceRoot: string;
  readonly scripts: ReadonlyArray<ProjectScript>;
}

export interface PrewarmOutcome {
  readonly status: "applied" | "skipped" | "failed";
  readonly detail: string;
}

export interface PrewarmCheck {
  readonly scriptName: string;
  readonly key: string;
  readonly commit: string;
  readonly snapshot: boolean;
  /** Snapshot files missing from the worktree, or differing in size. */
  readonly missing: ReadonlyArray<string>;
  /** Ignored output files the worktree has that the snapshot for its inputs lacks. */
  readonly extra: ReadonlyArray<string>;
  readonly inputsChanged: boolean;
}

export class WorktreePrewarm extends Context.Service<
  WorktreePrewarm,
  {
    /**
     * The project's prewarm script, or null when it has none. `run` fills the worktree's missing
     * outputs from the snapshot for its HEAD, making one first when `allowCommand` permits.
     */
    readonly forWorktree: (input: {
      readonly project: PrewarmProject;
      readonly worktreePath: string;
      /** A new checkout cannot have changed inputs; an older one is checked first. */
      readonly fresh: boolean;
      readonly allowCommand: boolean;
      /**
       * A worktree kept ready for a later thread: it remembers which snapshot it holds, so the
       * thread that takes it skips the copy, or replaces the outputs when its HEAD moved.
       */
      readonly ready?: boolean;
      readonly onLine?: (line: string) => Effect.Effect<void>;
    }) => Effect.Effect<{
      readonly script: ProjectScript;
      readonly run: Effect.Effect<PrewarmOutcome>;
    } | null>;
    /** Makes the snapshot for `ref` ahead of time; the template stays warm for the next one. */
    readonly prewarm: (input: {
      readonly project: PrewarmProject;
      readonly cwd: string;
      readonly ref: string;
    }) => Effect.Effect<PrewarmOutcome>;
    /** Replaces a worktree's outputs with the snapshot for its HEAD, deleting stale ones. */
    readonly refresh: (input: {
      readonly project: PrewarmProject;
      readonly worktreePath: string;
    }) => Effect.Effect<PrewarmOutcome>;
    readonly check: (input: {
      readonly project: PrewarmProject;
      readonly worktreePath: string;
    }) => Effect.Effect<PrewarmCheck | null, WorktreePrewarmError>;
  }
>()("t3/project/WorktreePrewarm") {}

/** Plain patterns are globs, so `**` and `*` mean what they do in `.gitignore`. */
export const prewarmPathspecs = (patterns: ReadonlyArray<string>): Array<string> =>
  patterns.map((pattern) => (pattern.startsWith(":") ? pattern : `:(glob)${pattern}`));

export const prewarmKey = (input: {
  readonly command: string;
  readonly prewarm: ProjectScriptPrewarm;
  readonly platform: string;
  readonly inputsListing: string;
}) =>
  NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify({
        format: FORMAT,
        command: input.command,
        outputs: input.prewarm.outputs,
        inputs: input.prewarm.inputs,
        platform: input.platform,
      }),
    )
    .update("\0")
    .update(input.inputsListing)
    .digest("hex")
    .slice(0, 32);

const splitNul = (stdout: string) => stdout.split("\0").filter((entry) => entry.length > 0);

const runWithConcurrency = async <A>(
  items: ReadonlyArray<A>,
  concurrency: number,
  fn: (item: A, index: number) => Promise<void>,
) => {
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      await fn(items[index]!, index);
    }
  });
  await Promise.all(workers);
};

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

export const make = Effect.gen(function* () {
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const processes = yield* ProcessRunner.ProcessRunner;
  const settings = yield* ServerSettings.ServerSettingsService;
  const { providerStatusCacheDir } = yield* ServerConfig.ServerConfig;
  const hostEnvironment = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const architecture = yield* HostProcess.Architecture;
  const removeTree = yield* makeRemoveTreeOffThread;
  const scope = yield* Effect.scope;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const rootDir = path.join(providerStatusCacheDir, "worktree-prewarm");
  const templateLocks = yield* KeyedLock.make<string>();
  const pending = new Map<
    string,
    {
      readonly done: Deferred.Deferred<string | null, WorktreePrewarmError>;
      readonly listeners: Set<(line: string) => Effect.Effect<void>>;
    }
  >();
  // Snapshots being copied from; eviction leaves them alone.
  const inUse = new Map<string, number>();

  const fail = (detail: string) => new WorktreePrewarmError({ detail });
  const io = <A>(what: string, run: () => Promise<A>) =>
    Effect.tryPromise({ try: run, catch: (cause) => fail(`${what}: ${String(cause)}`) });

  const runGit = (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
    options: { readonly stdin?: string; readonly env?: NodeJS.ProcessEnv } = {},
  ) =>
    git
      .execute({
        operation: `WorktreePrewarm.${operation}`,
        cwd,
        args,
        allowNonZeroExit: true,
        timeoutMs: null,
        maxOutputBytes: MAX_LIST_BYTES,
        ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
        ...(options.env === undefined ? {} : { env: options.env }),
      })
      .pipe(Effect.mapError((error) => fail(`git ${args[0] ?? ""} failed: ${error.message}`)));
  const gitOk = (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
    options?: { readonly stdin?: string; readonly env?: NodeJS.ProcessEnv },
  ) =>
    runGit(operation, cwd, args, options).pipe(
      Effect.flatMap((result) =>
        result.exitCode === 0
          ? Effect.succeed(result.stdout)
          : Effect.fail(
              fail(
                `git ${args.filter((arg) => !arg.startsWith("-c") && !arg.includes("=")).join(" ")} exited with ${result.exitCode}: ${result.stderr.trim().slice(0, 400)}`,
              ),
            ),
      ),
    );

  const resolveScript = Effect.fn("WorktreePrewarm.resolveScript")(function* (
    project: PrewarmProject,
  ) {
    const current = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (current === null) return null;
    return prewarmProjectScript(resolveProjectScripts(current, project));
  });

  const describe = Effect.fn("WorktreePrewarm.describe")(function* (cwd: string, ref: string) {
    const [commonDir, commit] = (yield* gitOk("describe", cwd, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
      `${ref}^{commit}`,
    ]))
      .trim()
      .split("\n");
    if (!commonDir || !commit) return yield* fail(`cannot resolve ${ref}`);
    const realCommonDir = yield* io("resolve the repository", () => NodeFSP.realpath(commonDir));
    const repositoryKey = NodeCrypto.createHash("sha256")
      .update(realCommonDir)
      .digest("hex")
      .slice(0, 16);
    return { commonDir: realCommonDir, commit, store: path.join(rootDir, repositoryKey) };
  });

  const emptyTree = (cwd: string) =>
    gitOk("emptyTree", cwd, ["hash-object", "-t", "tree", "/dev/null"]).pipe(
      Effect.map((stdout) => stdout.trim()),
    );

  const keyFor = Effect.fn("WorktreePrewarm.keyFor")(function* (
    cwd: string,
    commit: string,
    script: ProjectScript & { readonly prewarm: ProjectScriptPrewarm },
  ) {
    const listing =
      script.prewarm.inputs.length === 0
        ? yield* gitOk("tree", cwd, ["rev-parse", `${commit}^{tree}`])
        : // Against the empty tree, which Git knows without storing; ls-tree has no glob pathspecs.
          yield* gitOk("inputs", cwd, [
            "diff-tree",
            "-r",
            "-z",
            "--no-renames",
            "--full-index",
            yield* emptyTree(cwd),
            commit,
            "--",
            ...prewarmPathspecs(script.prewarm.inputs),
          ]);
    return prewarmKey({
      command: script.command,
      prewarm: script.prewarm,
      platform: `${platform}-${architecture}`,
      inputsListing: listing,
    });
  });

  const inputsChanged = Effect.fn("WorktreePrewarm.inputsChanged")(function* (
    worktreePath: string,
    prewarm: ProjectScriptPrewarm,
  ) {
    const status = yield* gitOk("status", worktreePath, [
      "status",
      "--porcelain",
      "-z",
      "--untracked-files=all",
      "--",
      ...(prewarm.inputs.length === 0 ? ["."] : prewarmPathspecs(prewarm.inputs)),
    ]);
    return status.length > 0;
  });

  const readManifest = (snapshot: string) =>
    io("read the snapshot", () =>
      NodeFSP.readFile(path.join(snapshot, "manifest.json"), "utf8"),
    ).pipe(
      Effect.map((text) => JSON.parse(text) as Manifest),
      Effect.orElseSucceed(() => null),
    );

  /** The snapshot's manifest when every file is still as it was stored, else null. */
  const intactManifest = Effect.fn("WorktreePrewarm.intactManifest")(function* (snapshot: string) {
    const manifest = yield* readManifest(snapshot);
    if (manifest === null || manifest.format !== FORMAT) return null;
    const intact = yield* io("check the snapshot", async () => {
      let ok = true;
      await runWithConcurrency(manifest.files, FILE_CONCURRENCY, async ([file, size, mtimeMs]) => {
        if (!ok) return;
        const stat = await NodeFSP.lstat(path.join(snapshot, "files", file)).catch(() => undefined);
        if (!stat?.isFile() || stat.size !== size || Math.floor(stat.mtimeMs) !== mtimeMs) {
          ok = false;
        }
      });
      return ok;
    }).pipe(Effect.orElseSucceed(() => false));
    return intact ? manifest : null;
  });

  // Renamed first so nothing reads a half-deleted snapshot.
  const discard = Effect.fn("WorktreePrewarm.discard")(
    function* (target: string) {
      const trashed = `${target}.trash-${NodeCrypto.randomUUID()}`;
      yield* io("discard", () => NodeFSP.rename(target, trashed));
      yield* removeTree(trashed);
    },
    (effect) => effect.pipe(Effect.uninterruptible, Effect.ignore),
  );

  /** One server at a time per repository: a dev server and the app share the cache folder. */
  const withFileLock = <A, E, R>(store: string, effect: Effect.Effect<A, E, R>) => {
    const lockPath = path.join(store, "lock");
    const acquire: Effect.Effect<void, WorktreePrewarmError> = io("lock the template", async () => {
      await NodeFSP.mkdir(store, { recursive: true });
      try {
        await NodeFSP.writeFile(lockPath, String(process.pid), { flag: "wx" });
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const holder = Number(await NodeFSP.readFile(lockPath, "utf8").catch(() => ""));
        if (!Number.isInteger(holder) || holder <= 0 || !isAlive(holder)) {
          await NodeFSP.rm(lockPath, { force: true });
        }
        return false;
      }
    }).pipe(
      Effect.flatMap((locked) =>
        locked ? Effect.void : Effect.sleep(LOCK_RETRY).pipe(Effect.andThen(acquire)),
      ),
    );
    return Effect.acquireUseRelease(
      Effect.suspend(() => acquire),
      () => effect,
      () => io("unlock", () => NodeFSP.rm(lockPath, { force: true })).pipe(Effect.ignore),
    );
  };

  const ensureTemplate = Effect.fn("WorktreePrewarm.ensureTemplate")(function* (
    store: string,
    commonDir: string,
  ) {
    const template = path.join(store, "template");
    const alternates = yield* io("read the template", () =>
      NodeFSP.readFile(path.join(template, ".git", "objects", "info", "alternates"), "utf8"),
    ).pipe(Effect.orElseSucceed(() => ""));
    if (alternates.split("\n").includes(path.join(commonDir, "objects"))) return template;
    yield* io("prepare the template", () => NodeFSP.mkdir(store, { recursive: true }));
    if (NodeFS.existsSync(template)) yield* discard(template);
    // Shares the repository's objects; nothing is registered in the repository itself.
    yield* gitOk("cloneTemplate", store, [
      ...TEMPLATE_GIT,
      "clone",
      "--quiet",
      "--shared",
      "--no-checkout",
      "--",
      commonDir,
      template,
    ]);
    return template;
  });

  const listOutputs = (cwd: string, prewarm: ProjectScriptPrewarm) =>
    gitOk("outputs", cwd, [
      "ls-files",
      "-z",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--",
      ...prewarmPathspecs(prewarm.outputs),
    ]).pipe(Effect.map(splitNul));

  const evict = Effect.fn("WorktreePrewarm.evict")(function* (store: string) {
    const snapshots = path.join(store, "snapshots");
    const now = yield* Clock.currentTimeMillis;
    const abandoned: Array<string> = [];
    const entries = yield* io("list snapshots", async () => {
      const names = await NodeFSP.readdir(snapshots).catch(() => [] as Array<string>);
      const stats = await Promise.all(
        names.map(async (name) => {
          const directory = path.join(snapshots, name);
          if (name.startsWith(".")) {
            // Left by a crash or a cancelled build: a day is longer than any build.
            const stat = await NodeFSP.stat(directory).catch(() => undefined);
            if (stat && now - stat.mtimeMs > 24 * 60 * 60 * 1000) abandoned.push(directory);
            return null;
          }
          const stat = await NodeFSP.stat(directory).catch(() => undefined);
          return stat ? { directory, used: stat.mtimeMs } : null;
        }),
      );
      return stats.flatMap((entry) => (entry === null ? [] : [entry]));
    });
    yield* Effect.forEach(abandoned, (directory) => removeTree(directory).pipe(Effect.ignore), {
      discard: true,
    });
    const stale = entries
      .toSorted((left, right) => right.used - left.used)
      .slice(KEEP_SNAPSHOTS)
      .filter((entry) => !inUse.has(entry.directory));
    yield* Effect.forEach(stale, (entry) => discard(entry.directory), { discard: true });
  });

  const emitter = (listeners: Set<(line: string) => Effect.Effect<void>>) => {
    let buffer = "";
    let latest: string | null = null;
    let reportedAt = 0;
    const flush = (force: boolean) => {
      const now = performance.now();
      if (latest === null || (!force && now - reportedAt < LINE_REPORT_MS)) return;
      const line = latest;
      latest = null;
      reportedAt = now;
      for (const listener of listeners) runFork(listener(line));
    };
    return {
      chunk: (chunk: Uint8Array) => {
        buffer += Buffer.from(chunk).toString("utf8");
        const lines = buffer.split(/\r\n|\r|\n/);
        buffer = lines.pop() ?? "";
        const last = lines.findLast((line) => line.trim().length > 0);
        if (last !== undefined) latest = last.trim().slice(0, 400);
        flush(false);
      },
      line: (line: string) => {
        latest = line;
        flush(true);
      },
      end: () => flush(true),
    };
  };

  /** Checks the template out at `commit`, runs the script there, and stores what it wrote. */
  const build = Effect.fn("WorktreePrewarm.build")(function* (input: {
    readonly project: PrewarmProject;
    readonly script: ProjectScript & { readonly prewarm: ProjectScriptPrewarm };
    readonly commonDir: string;
    readonly store: string;
    readonly commit: string;
    readonly key: string;
    readonly report: ReturnType<typeof emitter>;
  }) {
    const { store, commit, key, script, report } = input;
    const snapshot = path.join(store, "snapshots", key);
    if ((yield* intactManifest(snapshot)) !== null) return snapshot;
    // Changed since it was stored, or left half-written: it would block publishing the new one.
    if (NodeFS.existsSync(snapshot)) yield* discard(snapshot);
    report.line("preparing the template checkout");
    const template = yield* ensureTemplate(store, input.commonDir);
    yield* gitOk(
      "checkoutTemplate",
      template,
      [...TEMPLATE_GIT, "checkout", "--quiet", "--force", "--detach", commit],
      { env: { GIT_LFS_SKIP_SMUDGE: "1" } },
    );
    // Untracked files and every earlier output go; other ignored files are the tools' caches.
    yield* gitOk("cleanTemplate", template, ["clean", "-ffdq"]);
    yield* gitOk("cleanOutputs", template, [
      "clean",
      "-ffdqX",
      "--",
      ...prewarmPathspecs(script.prewarm.outputs),
    ]);
    report.line(`running ${script.name} in the template`);
    const result = yield* processes
      .run({
        command: "/bin/sh",
        args: ["-c", `exec 2>&1\n${script.command}`],
        cwd: template,
        env: {
          ...hostEnvironment,
          ...unsetInheritedRepositoryEnv(hostEnvironment, platform),
          T3CODE_PROJECT_ROOT: input.project.workspaceRoot,
          T3CODE_WORKTREE_PATH: template,
          T3CODE_PREWARM: "1",
          NO_COLOR: "1",
        },
        timeout: COMMAND_TIMEOUT,
        timeoutBehavior: "timedOutResult",
        maxOutputBytes: 64 * 1024,
        outputMode: "truncate",
        onStdoutChunk: report.chunk,
      })
      .pipe(Effect.mapError((error) => fail(`${script.name} could not start: ${error.message}`)));
    report.end();
    if (result.timedOut) return yield* fail(`${script.name} timed out after ${COMMAND_TIMEOUT}`);
    if (result.code !== 0) {
      const tail = result.stdout.trim().split("\n").slice(-3).join(" ").slice(-300);
      return yield* fail(`${script.name} exited with ${result.code}${tail ? `: ${tail}` : ""}`);
    }
    const head = (yield* gitOk("templateHead", template, ["rev-parse", "HEAD"])).trim();
    if (head !== commit) return yield* fail(`${script.name} moved the template off ${commit}`);
    const files = yield* listOutputs(template, script.prewarm);
    if (files.length === 0) {
      return yield* fail(`${script.name} wrote no ignored files matching its outputs`);
    }

    const staging = path.join(store, "snapshots", `.staging-${NodeCrypto.randomUUID()}`);
    yield* Effect.gen(function* () {
      const manifestFiles = yield* io("store the outputs", async () => {
        const stored = new Array<readonly [string, number, number]>(files.length);
        const made = new Map<string, Promise<void>>();
        const ensureDir = (directory: string) => {
          let pendingDir = made.get(directory);
          if (pendingDir === undefined) {
            pendingDir = NodeFSP.mkdir(directory, { recursive: true }).then(() => undefined);
            made.set(directory, pendingDir);
          }
          return pendingDir;
        };
        await runWithConcurrency(files, FILE_CONCURRENCY, async (file, index) => {
          const target = path.join(staging, "files", file);
          await ensureDir(path.dirname(target));
          await NodeFSP.copyFile(
            path.join(template, file),
            target,
            NodeFS.constants.COPYFILE_EXCL | NodeFS.constants.COPYFILE_FICLONE,
          );
          const stat = await NodeFSP.lstat(target);
          stored[index] = [file, stat.size, Math.floor(stat.mtimeMs)];
        });
        return stored;
      });
      const manifest: Manifest = {
        format: FORMAT,
        key,
        commit,
        createdAt: DateTime.formatIso(yield* DateTime.now),
        files: manifestFiles,
      };
      yield* io("store the outputs", () =>
        NodeFSP.writeFile(path.join(staging, "manifest.json"), JSON.stringify(manifest)),
      );
      yield* io("publish the snapshot", async () => {
        try {
          await NodeFSP.rename(staging, snapshot);
        } catch (error) {
          // Another server published the same key first; its copy is as good.
          if (!["ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) {
            throw error;
          }
        }
      }).pipe(Effect.uninterruptible);
    }).pipe(
      Effect.ensuring(
        Effect.suspend(() => (NodeFS.existsSync(staging) ? removeTree(staging) : Effect.void)).pipe(
          Effect.ignore,
        ),
      ),
    );
    yield* evict(store).pipe(Effect.ignore);
    report.line(`stored ${files.length} generated files`);
    return snapshot;
  });

  /**
   * The snapshot for `key`, building it when missing and allowed. One build per key runs at a
   * time and outlives a caller that stops waiting, so the next worktree still gets it.
   */
  const snapshotFor = Effect.fn("WorktreePrewarm.snapshotFor")(function* (input: {
    readonly project: PrewarmProject;
    readonly script: ProjectScript & { readonly prewarm: ProjectScriptPrewarm };
    readonly commonDir: string;
    readonly store: string;
    readonly commit: string;
    readonly key: string;
    readonly allowCommand: boolean;
    readonly onLine: ((line: string) => Effect.Effect<void>) | undefined;
  }) {
    const snapshot = path.join(input.store, "snapshots", input.key);
    if ((yield* intactManifest(snapshot)) !== null) return snapshot;
    if (!input.allowCommand) return null;
    const pendingKey = `${input.store}\0${input.key}`;
    let job = pending.get(pendingKey);
    if (job === undefined) {
      const created = {
        done: yield* Deferred.make<string | null, WorktreePrewarmError>(),
        listeners: new Set<(line: string) => Effect.Effect<void>>(),
      };
      job = created;
      pending.set(pendingKey, created);
      const report = emitter(created.listeners);
      yield* templateLocks
        .withLock(input.store, withFileLock(input.store, build({ ...input, report })))
        .pipe(
          Effect.exit,
          Effect.flatMap((exit) => Deferred.done(created.done, exit)),
          Effect.ensuring(Effect.sync(() => pending.delete(pendingKey))),
          Effect.forkIn(scope),
        );
    }
    const listener = input.onLine;
    if (listener !== undefined) job.listeners.add(listener);
    return yield* Deferred.await(job.done).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (listener !== undefined) job.listeners.delete(listener);
        }),
      ),
    );
  });

  /** Copies the snapshot's files into the worktree where Git ignores them and nothing is there. */
  const fill = Effect.fn("WorktreePrewarm.fill")(function* (
    snapshot: string,
    worktreePath: string,
  ) {
    inUse.set(snapshot, (inUse.get(snapshot) ?? 0) + 1);
    return yield* Effect.gen(function* () {
      const manifest = yield* intactManifest(snapshot);
      if (manifest === null) return null;
      const all = manifest.files.map(([file]) => file);
      // Tracked paths and paths the worktree does not ignore stay the checkout's.
      const ignored = new Set(
        splitNul(
          (yield* runGit("checkIgnore", worktreePath, ["check-ignore", "-z", "--stdin"], {
            stdin: all.map((file) => `${file}\0`).join(""),
          })).stdout,
        ),
      );
      const root = yield* io("resolve the worktree", () => NodeFSP.realpath(worktreePath));
      const copied: Array<string> = [];
      const result = yield* io("copy the outputs", async () => {
        let present = 0;
        const checked = new Map<string, Promise<boolean>>();
        // A tracked symlink could point a folder outside the worktree.
        const inside = (directory: string) => {
          let known = checked.get(directory);
          if (known === undefined) {
            known = (async () => {
              await NodeFSP.mkdir(directory, { recursive: true });
              const real = await NodeFSP.realpath(directory);
              return real === root || real.startsWith(`${root}${path.sep}`);
            })();
            checked.set(directory, known);
          }
          return known;
        };
        const wanted = all.filter((file) => ignored.has(file));
        await runWithConcurrency(wanted, FILE_CONCURRENCY, async (file) => {
          const target = path.join(worktreePath, file);
          if (
            await NodeFSP.lstat(target).then(
              () => true,
              () => false,
            )
          ) {
            present++;
            return;
          }
          if (!(await inside(path.dirname(target)))) return;
          await NodeFSP.copyFile(
            path.join(snapshot, "files", file),
            target,
            NodeFS.constants.COPYFILE_EXCL | NodeFS.constants.COPYFILE_FICLONE,
          );
          copied.push(target);
        });
        return { copied: copied.length, present, skipped: all.length - wanted.length };
      }).pipe(
        Effect.onError(() =>
          io("undo a partial copy", () =>
            runWithConcurrency(copied, FILE_CONCURRENCY, (file) =>
              NodeFSP.rm(file, { force: true }),
            ),
          ).pipe(Effect.ignore),
        ),
      );
      // Most recently used first when evicting.
      const seconds = (yield* Clock.currentTimeMillis) / 1000;
      yield* io("touch", () => NodeFSP.utimes(snapshot, seconds, seconds)).pipe(Effect.ignore);
      return { ...result, commit: manifest.commit };
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          const count = (inUse.get(snapshot) ?? 1) - 1;
          if (count <= 0) inUse.delete(snapshot);
          else inUse.set(snapshot, count);
        }),
      ),
    );
  });

  const describeFill = (filled: { copied: number; present: number; skipped: number }) =>
    [
      `copied ${filled.copied} generated files`,
      filled.present > 0 ? `${filled.present} already there` : null,
      filled.skipped > 0 ? `${filled.skipped} not ignored here` : null,
    ]
      .filter((part) => part !== null)
      .join(", ");

  const outcome = (status: PrewarmOutcome["status"], detail: string): PrewarmOutcome => ({
    status,
    detail,
  });

  const withPrewarm = (script: ProjectScript | null) =>
    script !== null && script.prewarm !== undefined
      ? (script as ProjectScript & { readonly prewarm: ProjectScriptPrewarm })
      : null;

  const readyMarker = (worktreePath: string) =>
    gitOk("gitDir", worktreePath, ["rev-parse", "--path-format=absolute", "--git-dir"]).pipe(
      Effect.map((stdout) => path.join(stdout.trim(), READY_MARKER)),
    );

  const prepareAndFill = Effect.fn("WorktreePrewarm.prepareAndFill")(function* (input: {
    readonly project: PrewarmProject;
    readonly script: ProjectScript & { readonly prewarm: ProjectScriptPrewarm };
    readonly worktreePath: string;
    readonly allowCommand: boolean;
    readonly ready: boolean;
    readonly onLine: ((line: string) => Effect.Effect<void>) | undefined;
  }) {
    const described = yield* describe(input.worktreePath, "HEAD");
    const key = yield* keyFor(input.worktreePath, described.commit, input.script);
    const markerPath = yield* readyMarker(input.worktreePath);
    const marker = yield* io("read the ready marker", () =>
      NodeFSP.readFile(markerPath, "utf8").catch(() => null),
    );
    if (marker !== null) {
      // A thread's worktree fills like any other from here on.
      if (!input.ready)
        yield* io("clear the ready marker", () => NodeFSP.rm(markerPath, { force: true }));
      if (marker === key) return outcome("applied", "kept from the ready worktree");
      // Made for an earlier HEAD: none of those outputs may outlive their sources.
      const stale = yield* listOutputs(input.worktreePath, input.script.prewarm);
      yield* io("remove stale outputs", () =>
        runWithConcurrency(stale, FILE_CONCURRENCY, (file) =>
          NodeFSP.rm(path.join(input.worktreePath, file), { force: true }),
        ),
      );
      if (input.ready)
        yield* io("clear the ready marker", () => NodeFSP.rm(markerPath, { force: true }));
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const snapshot = yield* snapshotFor({ ...input, ...described, key });
      if (snapshot === null) {
        return outcome("skipped", "no snapshot for these inputs yet; T3 runs no command here");
      }
      const filled = yield* fill(snapshot, input.worktreePath);
      if (filled !== null) {
        if (input.ready)
          yield* io("write the ready marker", () => NodeFSP.writeFile(markerPath, key));
        return outcome(
          "applied",
          `${describeFill(filled)}${filled.commit === described.commit ? "" : ` (made at ${filled.commit.slice(0, 10)})`}`,
        );
      }
      // Changed since it was stored: never hand it out; build it again once.
      yield* Effect.logWarning("worktree prewarm snapshot changed; discarding it", { snapshot });
      yield* discard(snapshot);
    }
    return yield* fail("the snapshot kept changing while it was copied");
  });

  const settle = (effect: Effect.Effect<PrewarmOutcome, WorktreePrewarmError>) =>
    effect.pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
        const error = Cause.squash(cause);
        const detail = error instanceof Error ? error.message : String(error);
        return Effect.logWarning("worktree prewarm failed", { cause }).pipe(
          Effect.as(outcome("failed", detail)),
        );
      }),
    );

  const forWorktree: WorktreePrewarm["Service"]["forWorktree"] = Effect.fn(
    "WorktreePrewarm.forWorktree",
  )(function* (input) {
    const script = withPrewarm(yield* resolveScript(input.project));
    if (script === null) return null;
    if (platform === "win32") {
      return { script, run: Effect.succeed(outcome("skipped", "not supported on Windows")) };
    }
    const run = Effect.gen(function* () {
      if (!input.fresh && (yield* inputsChanged(input.worktreePath, script.prewarm))) {
        return outcome("skipped", "the worktree has uncommitted changes to the inputs");
      }
      return yield* prepareAndFill({
        project: input.project,
        script,
        worktreePath: input.worktreePath,
        allowCommand: input.allowCommand,
        ready: input.ready === true,
        onLine: input.onLine,
      });
    });
    return { script, run: settle(run) };
  });

  const prewarm: WorktreePrewarm["Service"]["prewarm"] = Effect.fn("WorktreePrewarm.prewarm")(
    function* (input) {
      const script = withPrewarm(yield* resolveScript(input.project));
      if (script === null) return outcome("skipped", "the project has no prewarm script");
      return yield* settle(
        Effect.gen(function* () {
          const described = yield* describe(input.cwd, input.ref);
          const key = yield* keyFor(input.cwd, described.commit, script);
          yield* snapshotFor({
            project: input.project,
            script,
            ...described,
            key,
            allowCommand: true,
            onLine: undefined,
          });
          return outcome("applied", `snapshot ${key.slice(0, 12)} ready for ${input.ref}`);
        }),
      );
    },
  );

  const refresh: WorktreePrewarm["Service"]["refresh"] = Effect.fn("WorktreePrewarm.refresh")(
    function* (input) {
      const script = withPrewarm(yield* resolveScript(input.project));
      if (script === null) return outcome("skipped", "the project has no prewarm script");
      return yield* settle(
        Effect.gen(function* () {
          if (yield* inputsChanged(input.worktreePath, script.prewarm)) {
            return outcome("skipped", "the worktree has uncommitted changes to the inputs");
          }
          const described = yield* describe(input.worktreePath, "HEAD");
          const key = yield* keyFor(input.worktreePath, described.commit, script);
          const snapshot = yield* snapshotFor({
            project: input.project,
            script,
            ...described,
            key,
            allowCommand: true,
            onLine: undefined,
          });
          if (snapshot === null) return yield* fail("no snapshot");
          // Every earlier output goes, so a stub whose source was deleted does not survive.
          const stale = yield* listOutputs(input.worktreePath, script.prewarm);
          yield* io("remove stale outputs", () =>
            runWithConcurrency(stale, FILE_CONCURRENCY, (file) =>
              NodeFSP.rm(path.join(input.worktreePath, file), { force: true }),
            ),
          );
          const filled = yield* fill(snapshot, input.worktreePath);
          if (filled === null) return yield* fail("the snapshot changed while it was copied");
          return outcome("applied", `removed ${stale.length}, ${describeFill(filled)}`);
        }),
      );
    },
  );

  const check: WorktreePrewarm["Service"]["check"] = Effect.fn("WorktreePrewarm.check")(
    function* (input) {
      const script = withPrewarm(yield* resolveScript(input.project));
      if (script === null) return null;
      const described = yield* describe(input.worktreePath, "HEAD");
      const key = yield* keyFor(input.worktreePath, described.commit, script);
      const manifest = yield* intactManifest(path.join(described.store, "snapshots", key));
      const present = yield* listOutputs(input.worktreePath, script.prewarm);
      const changed = yield* inputsChanged(input.worktreePath, script.prewarm);
      if (manifest === null) {
        return {
          scriptName: script.name,
          key,
          commit: described.commit,
          snapshot: false,
          missing: [],
          extra: [],
          inputsChanged: changed,
        };
      }
      const expected = new Map(manifest.files.map(([file, size]) => [file, size]));
      const expectedFiles = [...expected.keys()];
      const sizes = yield* io("check the worktree", async () => {
        const result = new Array<number>(expectedFiles.length);
        await runWithConcurrency(expectedFiles, FILE_CONCURRENCY, async (file, index) => {
          result[index] = await NodeFSP.lstat(path.join(input.worktreePath, file)).then(
            (stat) => stat.size,
            () => -1,
          );
        });
        return result;
      });
      const missing = [...expected.entries()].flatMap(([file, size], index) =>
        sizes[index] === size ? [] : [file],
      );
      const extra = present.filter((file) => !expected.has(file));
      return {
        scriptName: script.name,
        key,
        commit: described.commit,
        snapshot: true,
        missing,
        extra,
        inputsChanged: changed,
      };
    },
  );

  return WorktreePrewarm.of({ forWorktree, prewarm, refresh, check });
});

const STAGE_STATUS = { applied: "done", skipped: "skipped", failed: "warning" } as const;

/**
 * Runs the project's prewarm script for a thread's new worktree inside the setup-script stage.
 * A no-op without the service or a prewarm script. Commands run only where the project's setup
 * script could; an existing snapshot is only files that command wrote, so it is copied anyway.
 */
export const startForLaunch = Effect.fn("WorktreePrewarm.startForLaunch")(function* (input: {
  /** Read when the caller's service is built: launches run in their requester's context. */
  readonly service: Option.Option<WorktreePrewarm["Service"]>;
  readonly tracker: WorktreeSetupTracker.WorktreeSetupTracker["Service"];
  readonly threadId: Parameters<WorktreeSetupTracker.WorktreeSetupTracker["Service"]["stage"]>[0];
  readonly project: PrewarmProject;
  readonly worktreePath: string | null;
  readonly fresh: boolean;
  readonly projectCommands: ProjectCommandsNow;
}) {
  const none = { present: false, whenNoScript: Effect.void, join: Effect.void } as const;
  const { service } = input;
  if (service._tag === "None" || input.worktreePath === null) return none;
  const { tracker, threadId } = input;
  const commands =
    typeof input.projectCommands === "string"
      ? input.projectCommands
      : yield* input.projectCommands;
  const prewarm = yield* service.value.forWorktree({
    project: input.project,
    worktreePath: input.worktreePath,
    fresh: input.fresh,
    allowCommand: commands === "permitted",
    onLine: (line) => tracker.stage(threadId, "setup-script", { detail: line }),
  });
  if (prewarm === null) return none;
  const name = prewarm.script.name;
  const report = (result: PrewarmOutcome) =>
    tracker.stage(threadId, "setup-script", { detail: `${name}: ${result.detail}` });
  if (prewarm.script.async === false) {
    const result = yield* prewarm.run;
    yield* report(result);
    return {
      present: true,
      whenNoScript: tracker.stageStatus(
        threadId,
        "setup-script",
        STAGE_STATUS[result.status],
        `${name}: ${result.detail}`,
      ),
      join: Effect.void,
    } as const;
  }
  const fiber = yield* prewarm.run.pipe(
    Effect.tap(report),
    // The setup script's own result stands; only a failure here is worth adding to it.
    Effect.tap((result) =>
      tracker.get(threadId).pipe(
        Effect.flatMap((snapshot) => {
          const stage = snapshot?.stages.find((entry) => entry.id === "setup-script");
          if (stage === undefined) return Effect.void;
          const detail = `${name}: ${result.detail}`;
          if (snapshot!.setupScript === null && stage.status === "running") {
            return tracker.stageStatus(
              threadId,
              "setup-script",
              STAGE_STATUS[result.status],
              detail,
            );
          }
          return result.status === "failed" && stage.status !== "failed"
            ? tracker.stageStatus(threadId, "setup-script", "warning", detail)
            : Effect.void;
        }),
      ),
    ),
    Effect.forkChild,
  );
  return {
    present: true,
    whenNoScript: Effect.void,
    join: Fiber.join(fiber).pipe(Effect.asVoid),
  } as const;
});

export const layer = Layer.effect(WorktreePrewarm, make).pipe(Layer.provide(ProcessRunner.layer));
