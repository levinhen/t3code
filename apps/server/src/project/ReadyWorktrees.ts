// oxlint-disable effecttsgo/node-builtin-import -- renames, device checks and pid files need node:fs.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

import type { Project } from "@t3tools/contracts/project";
import { DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL, type ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { VcsAutomaticFetchInterval } from "../vcs/VcsAutomaticFetchInterval.ts";
import { makeRemoveTreeOffThread } from "../vcs/removeTreeOffThread.ts";
import { resolveWorktreesDirectory } from "../worktreesDirectory.ts";
import * as ProjectService from "./ProjectService.ts";
import * as WorktreePrewarm from "./WorktreePrewarm.ts";

// The lock reason that marks a ready worktree; `git worktree prune` leaves locked ones alone.
const LOCK_REASON = "t3-ready";
const ENTRY_PREFIX = "ready-";
// In the worktree's Git folder: the pid of the server checking it out or filling it.
const BUSY_FILE = "t3-ready-busy";
const OWNER_FILE = "owner.json";
const LOCK_RETRY = "1 second";
const FIRST_PASS_DELAY = "20 seconds";

export type ReadyProject = Pick<Project, "id" | "workspaceRoot" | "scripts">;
export type ReadyWorktreeTake = NonNullable<GitVcsDriver.CreateWorktreeOptions["readyWorktree"]>;

export class ReadyWorktrees extends Context.Service<
  ReadyWorktrees,
  {
    /** Takes a ready worktree of `project`'s repository, or is undefined when it keeps none. */
    readonly takeFor: (project: ReadyProject) => Effect.Effect<ReadyWorktreeTake | undefined>;
    /** One pass over every repository: brings ready worktrees to the base's latest commit. */
    readonly maintain: Effect.Effect<void>;
  }
>()("t3/project/ReadyWorktrees") {}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

interface Repository {
  readonly root: string;
  readonly store: string;
}

/** `listProjects` names the projects whose settings decide which repositories keep ready worktrees. */
export const make = Effect.fn("ReadyWorktrees.make")(function* (
  listProjects: Effect.Effect<ReadonlyArray<Project>, unknown>,
) {
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const settings = yield* ServerSettings.ServerSettingsService;
  const prewarm = yield* Effect.serviceOption(WorktreePrewarm.WorktreePrewarm);
  const backgroundPolicy = yield* Effect.serviceOption(BackgroundPolicy.BackgroundPolicy);
  const fetchInterval = yield* VcsAutomaticFetchInterval;
  const config = yield* ServerConfig.ServerConfig;
  const home = yield* HostProcess.HomeDirectory;
  const removeTree = yield* makeRemoveTreeOffThread;
  const rootDir = path.join(config.stateDir, "ready-worktrees");
  const wake = yield* Queue.sliding<void>(1);
  const requestPass = Queue.offer(wake, undefined).pipe(Effect.asVoid);
  const passes = yield* Semaphore.make(1);
  // Entries a take may use, per store; an entry is in at most one of these and `busy`.
  const ready = new Map<string, Set<string>>();
  const busy = new Set<string>();
  // The commit each entry's outputs were last filled for.
  const filledFor = new Map<string, string>();

  const io = <A>(run: () => Promise<A>) => Effect.promise(run);
  const exists = (target: string) =>
    io(() =>
      NodeFSP.lstat(target).then(
        () => true,
        () => false,
      ),
    );

  const runGit = (operation: string, cwd: string, args: ReadonlyArray<string>) =>
    git
      .execute({
        operation: `ReadyWorktrees.${operation}`,
        cwd,
        args,
        allowNonZeroExit: true,
        timeoutMs: null,
        raisesOomScore: true,
      })
      .pipe(Effect.orElseSucceed(() => ({ exitCode: -1, stdout: "", stderr: "" })));
  const gitOk = (operation: string, cwd: string, args: ReadonlyArray<string>) =>
    runGit(operation, cwd, args).pipe(
      Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : null)),
    );

  const repositoryOf = Effect.fn("ReadyWorktrees.repositoryOf")(function* (root: string) {
    const commonDir = yield* gitOk("commonDir", root, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]);
    if (commonDir === null || commonDir === "") return null;
    const real = yield* io(() => NodeFSP.realpath(commonDir).catch(() => commonDir));
    const key = NodeCrypto.createHash("sha256").update(real).digest("hex").slice(0, 16);
    return { root, store: path.join(rootDir, key) } satisfies Repository;
  });

  // `.git` in a linked worktree names its folder in the repository's `worktrees/`.
  const adminDirOf = (entry: string) =>
    io(() =>
      NodeFSP.readFile(path.join(entry, ".git"), "utf8").then(
        (text) => {
          const match = /^gitdir: (.+)$/m.exec(text);
          return match ? path.resolve(entry, match[1]!.trim()) : null;
        },
        () => null,
      ),
    );

  const markBusy = (entry: string) =>
    adminDirOf(entry).pipe(
      Effect.flatMap((admin) =>
        admin === null
          ? Effect.void
          : io(() => NodeFSP.writeFile(path.join(admin, BUSY_FILE), String(process.pid))),
      ),
    );
  const clearBusy = (entry: string) =>
    adminDirOf(entry).pipe(
      Effect.flatMap((admin) =>
        admin === null
          ? Effect.void
          : io(() => NodeFSP.rm(path.join(admin, BUSY_FILE), { force: true })),
      ),
    );
  /** Null for a usable entry; otherwise why it is not. */
  const entryState = Effect.fn("ReadyWorktrees.entryState")(function* (entry: string) {
    const admin = yield* adminDirOf(entry);
    if (admin === null) return "broken" as const;
    const locked = yield* io(() =>
      NodeFSP.readFile(path.join(admin, "locked"), "utf8").catch(() => null),
    );
    if (locked?.trim() !== LOCK_REASON) return "broken" as const;
    const holder = Number(
      yield* io(() => NodeFSP.readFile(path.join(admin, BUSY_FILE), "utf8").catch(() => "")),
    );
    if (Number.isInteger(holder) && holder > 0) {
      // Left by a server that stopped mid-checkout: its files cannot be trusted.
      if (holder === process.pid || !isAlive(holder)) return "broken" as const;
      return "elsewhere" as const;
    }
    return null;
  });

  // Synchronous, so a take and the keeper never claim one entry between two steps.
  const claim = (store: string, entry: string) =>
    Effect.sync(() => {
      if (busy.has(entry)) return false;
      busy.add(entry);
      ready.get(store)?.delete(entry);
      return true;
    });
  const release = (store: string, entry: string, usable: boolean) =>
    Effect.sync(() => {
      busy.delete(entry);
      if (!usable) return;
      let entries = ready.get(store);
      if (entries === undefined) ready.set(store, (entries = new Set()));
      entries.add(entry);
    });

  const discard = Effect.fn("ReadyWorktrees.discard")(function* (root: string, entry: string) {
    filledFor.delete(entry);
    yield* runGit("unlock", root, ["worktree", "unlock", "--", entry]);
    if (yield* exists(path.join(entry, ".git"))) {
      yield* git
        .removeWorktree({ cwd: root, path: entry, force: true })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("could not remove a ready worktree", { entry, cause }),
          ),
        );
    }
    // Never registered, or Git gave up on it: the folder still has to go.
    if (yield* exists(entry)) {
      yield* removeTree(entry).pipe(Effect.ignore);
      yield* runGit("prune", root, ["worktree", "prune"]);
    }
  });

  /** One server at a time per store; the app and the backend replacing it share one. */
  const withStoreLock = <A, E, R>(store: string, effect: Effect.Effect<A, E, R>) => {
    const lockPath = path.join(store, "lock");
    const acquire: Effect.Effect<void> = io(async () => {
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
      acquire,
      () => effect,
      () => io(() => NodeFSP.rm(lockPath, { force: true })),
    );
  };

  const listEntries = (store: string) =>
    io(() => NodeFSP.readdir(store).catch(() => [] as Array<string>)).pipe(
      Effect.map((names) =>
        names
          .filter((name) => name.startsWith(ENTRY_PREFIX))
          .sort()
          .map((name) => path.join(store, name)),
      ),
    );

  /** Usable entries, published for takes at once; broken ones are removed. */
  const discover = Effect.fn("ReadyWorktrees.discover")(function* (repository: Repository) {
    const usable: Array<string> = [];
    for (const entry of yield* listEntries(repository.store)) {
      if (busy.has(entry)) continue;
      const state = yield* entryState(entry);
      if (state === "elsewhere") continue;
      if (state === "broken") {
        yield* discard(repository.root, entry);
        continue;
      }
      usable.push(entry);
      yield* release(repository.store, entry, true);
    }
    return usable;
  });

  const targetCommit = Effect.fn("ReadyWorktrees.targetCommit")(function* (
    root: string,
    fromOrigin: boolean,
  ) {
    const branch = yield* git.readCurrentBranch(root).pipe(Effect.orElseSucceed(() => null));
    if (branch !== null && fromOrigin) {
      const remote = yield* git
        .resolveWorktreeBaseRemote({ cwd: root, refName: branch })
        .pipe(Effect.orElseSucceed(() => null));
      if (remote !== null) {
        const fetched = yield* git
          .fetchWorktreeBaseCommit({ cwd: root, refName: branch, remote })
          .pipe(Effect.orElseSucceed(() => null));
        if (fetched !== null) return fetched.commitSha;
      }
    }
    return yield* git.resolveCommit({ cwd: root, revision: branch ?? "HEAD" }).pipe(
      Effect.map((resolved) => resolved.commitSha),
      Effect.orElseSucceed(() => null),
    );
  });

  const fill = Effect.fn("ReadyWorktrees.fill")(function* (
    project: ReadyProject,
    entry: string,
    commit: string,
  ) {
    if (filledFor.get(entry) === commit) return;
    const prepared =
      prewarm._tag === "None"
        ? null
        : yield* prewarm.value.forWorktree({
            project,
            worktreePath: entry,
            fresh: true,
            allowCommand: true,
            ready: true,
          });
    const result = prepared === null ? null : yield* prepared.run;
    if (result === null || result.status === "applied") filledFor.set(entry, commit);
  });

  /** False when the entry had to go. */
  const update = Effect.fn("ReadyWorktrees.update")(function* (
    project: ReadyProject,
    repository: Repository,
    entry: string,
    commit: string,
  ) {
    if (!(yield* claim(repository.store, entry))) return true;
    let usable = false;
    yield* markBusy(entry);
    yield* Effect.gen(function* () {
      const head = yield* gitOk("head", entry, ["rev-parse", "HEAD"]);
      if (head !== commit) {
        filledFor.delete(entry);
        // The thread that takes it runs the hooks when it checks out its branch.
        const moved = yield* runGit("checkout", entry, [
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "submodule.recurse=false",
          "checkout",
          "--quiet",
          "--detach",
          commit,
        ]);
        if (moved.exitCode !== 0) return;
      }
      yield* fill(project, entry, commit);
      usable = true;
    }).pipe(
      Effect.ensuring(clearBusy(entry)),
      Effect.ensuring(Effect.suspend(() => release(repository.store, entry, usable))),
    );
    if (!usable) yield* discard(repository.root, entry);
    return usable;
  });

  // A take renames the entry into the worktrees folder, which only works on one volume.
  const sameVolume = Effect.fn("ReadyWorktrees.sameVolume")(function* (
    current: ServerSettingsValue,
  ) {
    const worktreesDir = resolveWorktreesDirectory(
      current.worktreesDirectory,
      config.worktreesDir,
      path,
      home,
    );
    if (worktreesDir === null) return false;
    return yield* io(async () => {
      await NodeFSP.mkdir(worktreesDir, { recursive: true });
      await NodeFSP.mkdir(rootDir, { recursive: true });
      const [a, b] = await Promise.all([NodeFSP.stat(worktreesDir), NodeFSP.stat(rootDir)]);
      return a.dev === b.dev;
    }).pipe(Effect.orElseSucceed(() => false));
  });

  const create = Effect.fn("ReadyWorktrees.create")(function* (
    project: ReadyProject,
    repository: Repository,
    commit: string,
    current: ServerSettingsValue,
  ) {
    const entry = path.join(
      repository.store,
      `${ENTRY_PREFIX}${NodeCrypto.randomBytes(6).toString("hex")}`,
    );
    busy.add(entry);
    let usable = false;
    yield* Effect.gen(function* () {
      const created = yield* git
        .createWorktree(
          { cwd: repository.root, refName: commit, path: entry },
          // `git worktree move` refuses populated submodules; the launch fills them after a take.
          { fastCheckout: current.fastWorktreeCheckout, submodules: "none" },
        )
        .pipe(
          Effect.as(true),
          Effect.catch((cause) =>
            Effect.logWarning("could not create a ready worktree", { entry, cause }).pipe(
              Effect.as(false),
            ),
          ),
        );
      if (!created) return;
      const locked = yield* runGit("lock", repository.root, [
        "worktree",
        "lock",
        "--reason",
        LOCK_REASON,
        "--",
        entry,
      ]);
      if (locked.exitCode !== 0) return;
      yield* markBusy(entry);
      yield* fill(project, entry, commit).pipe(Effect.ensuring(clearBusy(entry)));
      usable = true;
    }).pipe(Effect.ensuring(Effect.suspend(() => release(repository.store, entry, usable))));
    if (!usable && (yield* exists(entry))) yield* discard(repository.root, entry);
    return usable;
  });

  const maintainRepository = Effect.fn("ReadyWorktrees.maintainRepository")(function* (
    project: ReadyProject,
    repository: Repository,
    want: number,
    current: ServerSettingsValue,
  ) {
    yield* withStoreLock(
      repository.store,
      Effect.gen(function* () {
        yield* io(() =>
          NodeFSP.writeFile(
            path.join(repository.store, OWNER_FILE),
            JSON.stringify({ projectId: project.id, root: repository.root }),
          ),
        );
        const entries = yield* discover(repository);
        for (const entry of entries.slice(want)) {
          if (yield* claim(repository.store, entry)) yield* discard(repository.root, entry);
        }
        if (want === 0) return;
        const resolved = resolveProjectSettings(current, project.id).settings;
        const commit = yield* targetCommit(repository.root, resolved.newWorktreesStartFromOrigin);
        if (commit === null) return;
        // Made in the template before any entry is held, so takes keep working meanwhile.
        if (prewarm._tag === "Some") {
          yield* prewarm.value.prewarm({ project, cwd: repository.root, ref: commit });
        }
        let count = 0;
        for (const entry of entries.slice(0, want)) {
          if (!(yield* exists(entry))) continue;
          if (yield* update(project, repository, entry, commit)) count++;
        }
        if (count < want && !(yield* sameVolume(current))) {
          return yield* Effect.logWarning(
            "ready worktrees need the worktrees folder on the T3 home folder's volume",
          );
        }
        for (; count < want; count++) {
          if (!(yield* create(project, repository, commit, current))) break;
        }
      }),
    );
  });

  /** Removes the ready worktrees of a repository no project keeps any for now. */
  const clearStore = Effect.fn("ReadyWorktrees.clearStore")(function* (store: string) {
    const owner = yield* io(() =>
      NodeFSP.readFile(path.join(store, OWNER_FILE), "utf8")
        .then((text) => JSON.parse(text) as { readonly root?: unknown })
        .catch(() => null),
    );
    const root = typeof owner?.root === "string" ? owner.root : null;
    yield* withStoreLock(
      store,
      Effect.gen(function* () {
        for (const entry of yield* listEntries(store)) {
          if (root !== null && (yield* claim(store, entry))) yield* discard(root, entry);
        }
      }),
    );
    if ((yield* listEntries(store)).length === 0) {
      ready.delete(store);
      yield* removeTree(store).pipe(Effect.ignore);
    }
  });

  const maintain: ReadyWorktrees["Service"]["maintain"] = Effect.gen(function* () {
    const current = yield* settings.getSettings;
    const projects = yield* listProjects;
    const wanted = new Map<string, { project: Project; repository: Repository; want: number }>();
    for (const project of projects) {
      if (project.deletedAt !== null) continue;
      const want = resolveProjectSettings(current, project.id).settings.readyWorktrees;
      if (want <= 0) continue;
      const repository = yield* repositoryOf(project.workspaceRoot);
      if (repository === null) continue;
      const known = wanted.get(repository.store);
      if (known === undefined || known.want < want)
        wanted.set(repository.store, { project, repository, want });
    }
    const stores = yield* io(() => NodeFSP.readdir(rootDir).catch(() => [] as Array<string>));
    for (const name of stores) {
      const store = path.join(rootDir, name);
      if (!wanted.has(store)) yield* clearStore(store);
    }
    for (const { project, repository, want } of wanted.values()) {
      yield* maintainRepository(project, repository, want, current).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("ready worktree upkeep failed", { projectId: project.id, cause }),
        ),
      );
    }
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("ready worktree upkeep failed", { cause })),
    passes.withPermits(1),
    Effect.withSpan("ReadyWorktrees.maintain"),
  );

  const take = Effect.fn("ReadyWorktrees.take")(
    function* (repository: Repository, input: GitVcsDriver.ReadyWorktreeCheckout) {
      const pick = yield* Effect.sync(() => {
        for (const entry of ready.get(repository.store) ?? []) {
          if (busy.has(entry)) continue;
          busy.add(entry);
          ready.get(repository.store)?.delete(entry);
          return entry;
        }
        return null;
      });
      if (pick === null) return false;
      const entry = pick;
      const moved = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          if ((yield* entryState(entry)) !== null || (yield* exists(input.worktreePath))) {
            return false;
          }
          yield* io(() => NodeFSP.mkdir(path.dirname(input.worktreePath), { recursive: true }));
          const unlocked = yield* runGit("unlock", input.cwd, ["worktree", "unlock", "--", entry]);
          if (unlocked.exitCode !== 0) return false;
          const renamed = yield* runGit("move", input.cwd, [
            "worktree",
            "move",
            "--",
            entry,
            input.worktreePath,
          ]);
          if (renamed.exitCode !== 0) {
            yield* runGit("relock", input.cwd, [
              "worktree",
              "lock",
              "--reason",
              LOCK_REASON,
              "--",
              entry,
            ]);
            return false;
          }
          // Same lock as `git worktree add --lock` gives, so a cancel removes this one too.
          if (input.lockReason !== undefined) {
            yield* runGit("lock", input.cwd, [
              "worktree",
              "lock",
              "--reason",
              input.lockReason,
              "--",
              input.worktreePath,
            ]);
          }
          return true;
        }),
      );
      filledFor.delete(entry);
      if (!moved) {
        yield* release(repository.store, entry, (yield* entryState(entry)) === null);
        return false;
      }
      yield* Effect.sync(() => busy.delete(entry));
      yield* requestPass;
      // Git runs the post-checkout hook here, as it would for `git worktree add`.
      const checkedOut = yield* runGit("checkoutBranch", input.worktreePath, [
        "-c",
        `checkout.workers=${input.checkoutWorkers}`,
        "checkout",
        "--quiet",
        input.checkoutRef,
      ]);
      if (checkedOut.exitCode === 0) return true;
      yield* Effect.logWarning("could not check out a ready worktree; using git worktree add", {
        worktreePath: input.worktreePath,
        stderr: checkedOut.stderr.slice(0, 400),
      });
      yield* runGit("unlock", input.cwd, ["worktree", "unlock", "--", input.worktreePath]);
      yield* git
        .removeWorktree({ cwd: input.cwd, path: input.worktreePath, force: true })
        .pipe(Effect.ignore);
      return false;
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("ready worktree take failed", { cause }).pipe(Effect.as(false)),
    ),
  );

  const takeFor: ReadyWorktrees["Service"]["takeFor"] = Effect.fn("ReadyWorktrees.takeFor")(
    function* (project) {
      const current = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (current === null) return undefined;
      if (resolveProjectSettings(current, project.id).settings.readyWorktrees <= 0) {
        return undefined;
      }
      const repository = yield* repositoryOf(project.workspaceRoot);
      if (repository === null) return undefined;
      return (input) => take(repository, input);
    },
  );

  const pass = Effect.gen(function* () {
    if (backgroundPolicy._tag === "Some" && !(yield* backgroundPolicy.value.shouldRunHostWork)) {
      return;
    }
    yield* maintain;
  });
  yield* Effect.sleep(FIRST_PASS_DELAY).pipe(Effect.andThen(requestPass), Effect.forkScoped);
  yield* Effect.raceFirst(
    Queue.take(wake),
    fetchInterval.pipe(
      Effect.flatMap((interval) =>
        Effect.sleep(Duration.isZero(interval) ? DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL : interval),
      ),
    ),
  ).pipe(Effect.andThen(pass), Effect.forever, Effect.forkScoped);
  // Turning it on or off takes effect without waiting for the next pass.
  const counts = (current: ServerSettingsValue) =>
    JSON.stringify([
      current.readyWorktrees,
      Object.entries(current.projectSettingsOverrides ?? {}).map(([id, entry]) => [
        id,
        entry?.readyWorktrees,
      ]),
    ]);
  let lastCounts = yield* settings.getSettings.pipe(
    Effect.map(counts),
    Effect.orElseSucceed(() => ""),
  );
  yield* settings.streamChanges.pipe(
    Stream.map(counts),
    Stream.filter((next) => {
      const changed = next !== lastCounts;
      lastCounts = next;
      return changed;
    }),
    Stream.runForEach(() => requestPass),
    Effect.forkScoped,
  );

  return ReadyWorktrees.of({ takeFor, maintain });
});

export const layer = Layer.effect(
  ReadyWorktrees,
  ProjectService.ProjectService.pipe(
    Effect.flatMap((projects) =>
      make(projects.snapshot.pipe(Effect.map((snapshot) => snapshot.projects))),
    ),
  ),
);

/** The `readyWorktree` option for a launch's worktree, when the project keeps ready ones. */
export const forLaunch = Effect.fn("ReadyWorktrees.forLaunch")(function* (input: {
  /** Read when the caller's service is built: launches run in their requester's context. */
  readonly service: Option.Option<ReadyWorktrees["Service"]>;
  readonly project: ReadyProject;
  readonly onTaken: Effect.Effect<void>;
}) {
  if (input.service._tag === "None") return {};
  const take = yield* input.service.value.takeFor(input.project);
  if (take === undefined) return {};
  const readyWorktree: ReadyWorktreeTake = (checkout) =>
    take(checkout).pipe(Effect.tap((taken) => (taken ? input.onTaken : Effect.void)));
  return { readyWorktree };
});
