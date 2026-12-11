// @effect-diagnostics nodeBuiltinImport:off - Runs git and scripts/fork-deploy.sh, and shares the fork-deploy directory with them.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type {
  DesktopRuntimeInfo,
  DesktopUpdateReleaseNote,
  DesktopUpdateState,
} from "@t3tools/contracts";
import { desktopUpdateChannelOf } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { msg } from "gt-i18n";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopForkDeploy from "../app/DesktopForkDeploy.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m } from "../i18n/messages.ts";
import * as IpcChannels from "../ipc/channels.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { createInitialDesktopUpdateState } from "./updateMachine.ts";

// The Fork app's updater: it follows origin/main of the checkout it was built from, builds a newer
// commit with scripts/fork-deploy.sh, and installs the build through DesktopForkInstaller's request
// file, so a warm install keeps the app and its running turns. It also builds and installs the
// commits scripts/fork-deploy.sh asks for.

const APP_BUNDLE = "T3 Code (Fork).app";
const FETCH_REFSPEC = "+refs/heads/main:refs/remotes/origin/main";
const REMOTE_REF = "refs/remotes/origin/main";
const STARTUP_DELAY = Duration.seconds(15);
const POLL_INTERVAL = Duration.hours(1);
const GIT_TIMEOUT_MS = 2 * 60 * 1_000;
const INSTALL_RESULT_POLLS = 1_200;
const RELEASE_NOTE_ITEMS = 100;
// Builds get the user's login PATH but none of the app's own variables (T3CODE_*, ELECTRON_*).
const COMMAND_ENV_NAMES = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "SSH_AUTH_SOCK",
];

const { logInfo, logWarning } = makeComponentLogger("fork-updates");

class ForkUpdateError extends Schema.TaggedError<ForkUpdateError>()("ForkUpdateError", {
  message: Schema.String,
}) {}

const BuildFile = Schema.fromJsonString(
  Schema.Struct({
    commit: Schema.String,
    version: Schema.String,
    shell: Schema.String,
    helper: Schema.String,
  }),
);
const decodeBuildFile = Schema.decodeUnknownOption(BuildFile);

const DeployRequest = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, commit: Schema.String }),
);
const decodeDeployRequest = Schema.decodeUnknownOption(DeployRequest);

const InstallRequest = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    helper: Schema.String,
    bundle: Schema.String,
    version: Schema.String,
    shell: Schema.String,
  }),
);
const encodeInstallRequest = Schema.encodeSync(InstallRequest);

interface Offer {
  readonly commit: string;
  readonly note: DesktopUpdateReleaseNote;
}

interface ReadyBuild extends Offer {
  readonly dir: string;
  readonly version: string;
  readonly shell: string;
  readonly helper: string;
}

interface Failure {
  readonly context: "check" | "download" | "install";
  readonly commit: string | null;
  readonly message: string;
}

interface Installed {
  readonly commit: string;
  readonly source: string;
}

export interface ForkUpdateSnapshot {
  readonly currentVersion: string;
  readonly runtimeInfo: DesktopRuntimeInfo;
  readonly disabledMessage: string | null;
  readonly checkedAt: string | null;
  readonly checking: boolean;
  readonly building: Option.Option<string>;
  readonly installing: boolean;
  /** origin/main, when it is ahead of the installed commit. */
  readonly offer: Option.Option<Offer>;
  readonly ready: Option.Option<ReadyBuild>;
  readonly failure: Option.Option<Failure>;
}

export const shortCommit = (commit: string) => commit.slice(0, 10);

/** `git log --format=%cI%x1f%s`, newest first. */
export function releaseNoteFromLog(commit: string, log: string): DesktopUpdateReleaseNote {
  const entries = log
    .split("\n")
    .filter((line) => line.includes("\x1f"))
    .map((line) => {
      const [date = "", subject = ""] = line.split("\x1f");
      return { date, subject };
    });
  return {
    version: shortCommit(commit),
    items: entries.slice(0, RELEASE_NOTE_ITEMS).map((entry) => entry.subject),
    totalItems: entries.length,
    ...(entries[0]?.date ? { releasedAt: entries[0].date } : {}),
  };
}

export function renderForkUpdateState(snapshot: ForkUpdateSnapshot): DesktopUpdateState {
  const base: DesktopUpdateState = {
    ...createInitialDesktopUpdateState(
      snapshot.currentVersion,
      snapshot.runtimeInfo,
      desktopUpdateChannelOf(snapshot.currentVersion),
    ),
    checkedAt: snapshot.checkedAt,
  };
  if (snapshot.disabledMessage !== null) return { ...base, message: snapshot.disabledMessage };
  const enabled: DesktopUpdateState = { ...base, enabled: true, status: "idle" };
  const offer = Option.getOrUndefined(snapshot.offer);
  // A finished build stays on offer until origin/main moves past it.
  const ready = Option.getOrUndefined(
    Option.filter(snapshot.ready, (build) => offer === undefined || offer.commit === build.commit),
  );
  const failure = Option.getOrUndefined(snapshot.failure);
  const offered = (shown: Offer) => ({
    availableVersion: shortCommit(shown.commit),
    releaseNotes: [shown.note],
  });

  if (Option.isSome(snapshot.building)) {
    const commit = snapshot.building.value;
    return {
      ...enabled,
      ...(offer?.commit === commit
        ? offered(offer)
        : { availableVersion: shortCommit(commit), releaseNotes: [] }),
      status: "downloading",
    };
  }
  if (ready !== undefined) {
    const installFailed = failure?.context === "install" && failure.commit === ready.commit;
    return {
      ...enabled,
      ...offered(ready),
      downloadedVersion: shortCommit(ready.commit),
      downloadPercent: 100,
      status: installFailed ? "error" : "downloaded",
      ...(installFailed
        ? { errorContext: "install" as const, message: failure.message, canRetry: true }
        : {}),
    };
  }
  if (offer !== undefined) {
    const buildFailed = failure?.context === "download" && failure.commit === offer.commit;
    return {
      ...enabled,
      ...offered(offer),
      status: buildFailed ? "error" : "available",
      ...(buildFailed
        ? { errorContext: "download" as const, message: failure.message, canRetry: true }
        : {}),
    };
  }
  if (snapshot.checking) return { ...enabled, status: "checking" };
  if (failure?.context === "check") {
    return { ...enabled, status: "error", errorContext: "check", message: failure.message };
  }
  return { ...enabled, status: snapshot.checkedAt === null ? "idle" : "up-to-date" };
}

const plistString = (plist: string, key: string) =>
  new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(plist)?.[1];

const readText = (path: string): string | undefined => {
  try {
    return NodeFS.readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

const firstLine = (text: string) => text.trim().split("\n", 1)[0] ?? "";

let lastId = 0;
const newId = (now: number) => `${now}-${process.pid}-${++lastId}`;

export interface ForkUpdatesConfig {
  readonly appVersion: string;
  readonly runtimeInfo: DesktopRuntimeInfo;
  /** Only packaged macOS builds are installed by scripts/fork-deploy.sh. */
  readonly supported: boolean;
  /** The installed app's Info.plist. A warm install replaces it under the running app. */
  readonly infoPlistPath: string;
  readonly deployDirectory: string;
  readonly logPath: string;
  readonly commandEnvironment: Effect.Effect<NodeJS.ProcessEnv>;
  readonly onBattery: Effect.Effect<boolean>;
  readonly onPowerEvent: (
    eventName: "resume" | "on-ac",
    listener: () => void,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly publish: (state: DesktopUpdateState) => Effect.Effect<void>;
}

export const make = Effect.fn("DesktopForkUpdates.make")(function* (config: ForkUpdatesConfig) {
  const backgroundScope = yield* Effect.scope;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const deployRequestPath = NodePath.join(config.deployDirectory, "deploy.json");

  const readInstalled = Effect.sync((): Option.Option<Installed> => {
    const plist = readText(config.infoPlistPath) ?? "";
    const commit = plistString(plist, "T3ForkCommit")?.replace(/-dirty$/, "");
    const source = plistString(plist, "T3ForkSource");
    return commit && source && NodeFS.existsSync(NodePath.join(source, "scripts", "fork-deploy.sh"))
      ? Option.some({ commit, source })
      : Option.none();
  });
  const requireInstalled = Effect.flatMap(
    readInstalled,
    Option.match({
      onNone: () =>
        Effect.fail(new ForkUpdateError({ message: "The installed app names no git checkout." })),
      onSome: Effect.succeed,
    }),
  );
  const initiallyInstalled = yield* readInstalled;

  const snapshotRef = yield* Ref.make<ForkUpdateSnapshot>({
    currentVersion: config.appVersion,
    runtimeInfo: config.runtimeInfo,
    disabledMessage: !config.supported
      ? "Updates from git need the packaged Fork app on macOS."
      : Option.isNone(initiallyInstalled)
        ? "Updates from git need a Fork app installed by scripts/fork-deploy.sh."
        : null,
    checkedAt: null,
    checking: false,
    building: Option.none(),
    installing: false,
    offer: Option.none(),
    ready: Option.none(),
    failure: Option.none(),
  });
  const stateRef = yield* Ref.make(renderForkUpdateState(yield* Ref.get(snapshotRef)));
  const changes = yield* PubSub.sliding<DesktopUpdateState>(16);
  const stateMutex = yield* Semaphore.make(1);
  const buildLock = yield* Semaphore.make(1);
  const installLock = yield* Semaphore.make(1);
  const autoBuilt = new Set<string>();

  const emitState = Effect.flatMap(Ref.get(stateRef), config.publish);
  const update = (f: (snapshot: ForkUpdateSnapshot) => ForkUpdateSnapshot) =>
    stateMutex
      .withPermits(1)(
        Effect.gen(function* () {
          const snapshot = f(yield* Ref.get(snapshotRef));
          const state = renderForkUpdateState(snapshot);
          yield* Ref.set(snapshotRef, snapshot);
          yield* Ref.set(stateRef, state);
          yield* PubSub.publish(changes, state);
        }),
      )
      .pipe(Effect.andThen(emitState));

  const run = (file: string, args: ReadonlyArray<string>, cwd: string) =>
    Effect.flatMap(config.commandEnvironment, (env) =>
      Effect.callback<{
        readonly code: number | null;
        readonly stdout: string;
        readonly stderr: string;
      }>((resume) => {
        const child = NodeChildProcess.execFile(
          file,
          args,
          { cwd, env, timeout: GIT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
          (error, stdout, stderr) => {
            const code = error === null ? 0 : typeof error.code === "number" ? error.code : null;
            resume(Effect.succeed({ code, stdout, stderr }));
          },
        );
        return Effect.sync(() => {
          child.kill();
        });
      }),
    );

  const git = (source: string, label: string, args: ReadonlyArray<string>) =>
    run("git", ["-C", source, ...args], source).pipe(
      Effect.flatMap((result) =>
        result.code === 0
          ? Effect.succeed(result.stdout.trim())
          : Effect.fail(
              new ForkUpdateError({
                message: `${label} failed: ${firstLine(result.stderr) || `exit ${result.code}`}`,
              }),
            ),
      ),
    );

  const contains = (source: string, commit: string, ancestor: string) =>
    run("git", ["-C", source, "merge-base", "--is-ancestor", ancestor, commit], source).pipe(
      Effect.flatMap((result) =>
        result.code === 0 || result.code === 1
          ? Effect.succeed(result.code === 0)
          : Effect.fail(
              new ForkUpdateError({
                message: `git merge-base failed: ${firstLine(result.stderr)}`,
              }),
            ),
      ),
    );

  const noteFor = (source: string, from: string, to: string) =>
    git(source, "git log", ["log", "--format=%cI%x1f%s", `${from}..${to}`]).pipe(
      Effect.map((log) => releaseNoteFromLog(to, log)),
      Effect.orElseSucceed(() => releaseNoteFromLog(to, "")),
    );

  const removeDirectory = (dir: string) =>
    Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true }));

  // origin/main, when it has commits the installed build lacks and lacks none the build has: an
  // agent's unpushed deploy is never replaced by the older commit it was built on.
  const findOffer = Effect.gen(function* () {
    const installed = yield* requireInstalled;
    yield* git(installed.source, "git fetch", [
      "-c",
      "gc.auto=0",
      "-c",
      "maintenance.auto=false",
      "fetch",
      "--quiet",
      "--no-write-fetch-head",
      "origin",
      FETCH_REFSPEC,
    ]);
    const remote = yield* git(installed.source, "git rev-parse", [
      "rev-parse",
      "--verify",
      `${REMOTE_REF}^{commit}`,
    ]);
    if (
      remote === installed.commit ||
      !(yield* contains(installed.source, remote, installed.commit))
    ) {
      return Option.none<Offer>();
    }
    return Option.some({
      commit: remote,
      note: yield* noteFor(installed.source, installed.commit, remote),
    });
  });

  const dropStaleReady = Effect.gen(function* () {
    const { ready } = yield* Ref.get(snapshotRef);
    const installed = yield* readInstalled;
    if (Option.isNone(ready) || Option.isNone(installed)) return;
    const stale = yield* contains(
      installed.value.source,
      installed.value.commit,
      ready.value.commit,
    ).pipe(Effect.orElseSucceed(() => false));
    if (!stale) return;
    yield* removeDirectory(ready.value.dir);
    yield* update((snapshot) => ({ ...snapshot, ready: Option.none() }));
  });

  const runBuild = (source: string, commit: string, dir: string) =>
    Effect.flatMap(config.commandEnvironment, (env) =>
      // An app that quits mid-build leaves the build running; the next launch offers what it staged.
      Effect.callback<number | null>((resume) => {
        const log = NodeFS.openSync(config.logPath, "a");
        try {
          const child = NodeChildProcess.spawn(
            "/bin/bash",
            [NodePath.join(source, "scripts", "fork-deploy.sh"), "build", commit, dir],
            { cwd: source, env, stdio: ["ignore", log, log] },
          );
          child.once("error", () => resume(Effect.succeed(null)));
          child.once("exit", (code) => resume(Effect.succeed(code)));
        } finally {
          NodeFS.closeSync(log);
        }
      }),
    );

  const readBuild = (dir: string) =>
    Option.filter(decodeBuildFile(readText(NodePath.join(dir, "build.json")) ?? ""), () =>
      NodeFS.existsSync(NodePath.join(dir, APP_BUNDLE)),
    );

  /** Builds `commit`, or returns the finished build when it already contains the commit. */
  const build = (commit: string) =>
    buildLock.withPermits(1)(
      Effect.gen(function* () {
        const installed = yield* requireInstalled;
        const { ready } = yield* Ref.get(snapshotRef);
        if (
          Option.isSome(ready) &&
          (yield* contains(installed.source, ready.value.commit, commit).pipe(
            Effect.orElseSucceed(() => false),
          ))
        ) {
          return ready;
        }
        const dir = NodePath.join(
          config.deployDirectory,
          `ready-${newId(yield* Clock.currentTimeMillis)}`,
        );
        yield* update((snapshot) => ({
          ...snapshot,
          building: Option.some(commit),
          failure: Option.none(),
        }));
        yield* logInfo("building a fork update", { commit });
        const code = yield* runBuild(installed.source, commit, dir);
        const built = code === 0 ? readBuild(dir) : Option.none();
        if (Option.isNone(built)) {
          yield* removeDirectory(dir);
          yield* logWarning("fork update build failed", { commit, code });
          yield* update((snapshot) => ({
            ...snapshot,
            building: Option.none(),
            failure: Option.some({
              context: "download",
              commit,
              message: m(
                msg`Building ${{ commit: shortCommit(commit) }} failed; see fork-deploy.log.`,
              ),
            }),
          }));
          return Option.none<ReadyBuild>();
        }
        const next: ReadyBuild = {
          ...built.value,
          dir,
          commit,
          note: yield* noteFor(installed.source, installed.commit, commit),
        };
        if (Option.isSome(ready)) yield* removeDirectory(ready.value.dir);
        yield* update((snapshot) => ({
          ...snapshot,
          building: Option.none(),
          ready: Option.some(next),
        }));
        return Option.some(next);
      }).pipe(
        Effect.catchTags({
          ForkUpdateError: (error) =>
            update((snapshot) => ({
              ...snapshot,
              building: Option.none(),
              failure: Option.some({ context: "download", commit, message: error.message }),
            })).pipe(Effect.as(Option.none<ReadyBuild>())),
        }),
        Effect.onInterrupt(() => update((snapshot) => ({ ...snapshot, building: Option.none() }))),
      ),
    );

  /**
   * Hands the build to DesktopForkInstaller and waits for its result. `keepResult` leaves the
   * result for scripts/fork-deploy.sh, which asked under the same id.
   */
  const installReady = (ready: ReadyBuild, id: string, keepResult: boolean) =>
    installLock.withPermits(1)(
      Effect.gen(function* () {
        yield* update((snapshot) => ({ ...snapshot, installing: true, failure: Option.none() }));
        yield* logInfo("installing a fork update", { commit: ready.commit, id });
        const resultPath = NodePath.join(config.deployDirectory, `result-${id}`);
        yield* Effect.sync(() =>
          DesktopForkDeploy.writeFileAtomic(
            NodePath.join(config.deployDirectory, "request.json"),
            encodeInstallRequest({
              id,
              helper: ready.helper,
              bundle: NodePath.join(ready.dir, APP_BUNDLE),
              version: ready.version,
              shell: ready.shell,
            }),
          ),
        );
        // A restart ends this process here; a warm install returns.
        let result: string | undefined;
        for (let poll = 0; poll < INSTALL_RESULT_POLLS && result === undefined; poll++) {
          yield* Effect.sleep(Duration.millis(500));
          result = readText(resultPath);
        }
        if (!keepResult) yield* Effect.sync(() => NodeFS.rmSync(resultPath, { force: true }));
        const [status, ...message] = (result ?? "error The install did not finish.")
          .trim()
          .split(" ");
        if (status === "ok") {
          yield* removeDirectory(ready.dir);
          yield* update((snapshot) => ({
            ...snapshot,
            installing: false,
            currentVersion: ready.version,
            ready: Option.none(),
            offer: Option.filter(snapshot.offer, (offer) => offer.commit !== ready.commit),
          }));
          return true;
        }
        yield* update((snapshot) => ({
          ...snapshot,
          installing: false,
          failure: Option.some({
            context: "install",
            commit: ready.commit,
            message: message.join(" "),
          }),
        }));
        return false;
      }).pipe(Effect.onInterrupt(() => update((snapshot) => ({ ...snapshot, installing: false })))),
    );

  const maybeAutoBuild = Effect.gen(function* () {
    const snapshot = yield* Ref.get(snapshotRef);
    if (Option.isNone(snapshot.offer) || Option.isSome(snapshot.building) || snapshot.installing) {
      return;
    }
    const { commit } = snapshot.offer.value;
    if (
      Option.exists(snapshot.ready, (ready) => ready.commit === commit) ||
      autoBuilt.has(commit)
    ) {
      return;
    }
    // On battery a build waits for the user, or for the charger.
    if (yield* config.onBattery) return;
    autoBuilt.add(commit);
    yield* Effect.forkIn(build(commit), backgroundScope);
  });

  const check = Effect.fn("DesktopForkUpdates.check")(function* (reason: string) {
    const snapshot = yield* Ref.get(snapshotRef);
    if (
      snapshot.disabledMessage !== null ||
      snapshot.checking ||
      Option.isSome(snapshot.building) ||
      snapshot.installing
    ) {
      return { checked: false, state: yield* Ref.get(stateRef) };
    }
    yield* update((current) => ({ ...current, checking: true }));
    yield* logInfo("checking origin/main for a fork update", { reason });
    const found = yield* Effect.result(findOffer);
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    if (found._tag === "Failure") {
      yield* logWarning("fork update check failed", { reason, message: found.failure.message });
      yield* update((current) => ({
        ...current,
        checking: false,
        checkedAt,
        failure: Option.some({ context: "check", commit: null, message: found.failure.message }),
      }));
    } else {
      const offer = found.success;
      yield* update((current) => ({
        ...current,
        checking: false,
        checkedAt,
        offer,
        // A failed build or install is shown only while its commit is still the one on offer.
        failure: Option.filter(
          current.failure,
          (failure) =>
            failure.context !== "check" &&
            Option.exists(offer, (next) => next.commit === failure.commit),
        ),
      }));
      yield* dropStaleReady;
      yield* maybeAutoBuild;
    }
    return { checked: true, state: yield* Ref.get(stateRef) };
  });

  const download = Effect.gen(function* () {
    const snapshot = yield* Ref.get(snapshotRef);
    if (snapshot.disabledMessage !== null || snapshot.installing || Option.isNone(snapshot.offer)) {
      return { accepted: false, completed: false, state: yield* Ref.get(stateRef) };
    }
    const ready = yield* build(snapshot.offer.value.commit);
    return { accepted: true, completed: Option.isSome(ready), state: yield* Ref.get(stateRef) };
  });

  const install = Effect.fn("DesktopForkUpdates.install")(function* (
    expectedVersion: string | undefined,
  ) {
    const snapshot = yield* Ref.get(snapshotRef);
    const ready = Option.filter(
      snapshot.ready,
      (build) => expectedVersion === undefined || shortCommit(build.commit) === expectedVersion,
    );
    if (
      snapshot.disabledMessage !== null ||
      snapshot.installing ||
      Option.isSome(snapshot.building) ||
      Option.isNone(ready)
    ) {
      return { accepted: false, completed: false, failed: false, state: yield* Ref.get(stateRef) };
    }
    const id = newId(yield* Clock.currentTimeMillis);
    const installed = yield* installReady(ready.value, id, false);
    return {
      accepted: true,
      completed: installed,
      failed: !installed,
      state: yield* Ref.get(stateRef),
    };
  });

  /** What scripts/fork-deploy.sh asks for: build the commit and install it right away. */
  const deploy = Effect.fn("DesktopForkUpdates.deploy")(function* (id: string, commit: string) {
    yield* logInfo("deploy requested", { id, commit });
    const ready = yield* build(commit);
    if (Option.isNone(ready)) {
      const { failure } = yield* Ref.get(snapshotRef);
      const message = Option.match(failure, {
        onNone: () => `Building ${shortCommit(commit)} failed; see fork-deploy.log.`,
        onSome: (current) => current.message,
      });
      yield* Effect.sync(() =>
        DesktopForkDeploy.writeFileAtomic(
          NodePath.join(config.deployDirectory, `result-${id}`),
          `error ${message}\n`,
        ),
      );
      return;
    }
    yield* installReady(ready.value, id, true);
  });

  const consumeDeployRequest = () => {
    const text = DesktopForkDeploy.readAndRemove(deployRequestPath);
    if (text === undefined) return;
    const request = Option.filter(
      decodeDeployRequest(text),
      // The id names result files; the commit goes to git and the build script.
      ({ id, commit }) => /^[\w-]+$/.test(id) && /^[0-9a-f]{40}$/.test(commit),
    );
    runFork(
      Option.isNone(request)
        ? logWarning("ignored an unreadable deploy request")
        : deploy(request.value.id, request.value.commit),
    );
  };

  // A build staged before the app last quit, still ahead of the installed commit, stays on offer.
  const restoreReady = Effect.gen(function* () {
    const installed = yield* requireInstalled;
    const names = yield* Effect.sync(() =>
      NodeFS.readdirSync(config.deployDirectory)
        .filter((name) => /^ready-[\w-]+$/.test(name))
        .sort()
        .reverse(),
    );
    let kept = Option.none<ReadyBuild>();
    for (const name of names) {
      const dir = NodePath.join(config.deployDirectory, name);
      const built = readBuild(dir);
      const keep =
        Option.isNone(kept) &&
        Option.isSome(built) &&
        built.value.commit !== installed.commit &&
        (yield* contains(installed.source, built.value.commit, installed.commit).pipe(
          Effect.orElseSucceed(() => false),
        ));
      if (keep && Option.isSome(built)) {
        kept = Option.some({
          ...built.value,
          dir,
          note: yield* noteFor(installed.source, installed.commit, built.value.commit),
        });
      } else {
        yield* removeDirectory(dir);
      }
    }
    yield* update((snapshot) => ({ ...snapshot, ready: kept }));
  });

  return DesktopUpdates.DesktopUpdates.of({
    getState: Ref.get(stateRef),
    isActionActive: Ref.get(snapshotRef).pipe(
      Effect.map(
        (snapshot) => snapshot.checking || snapshot.installing || Option.isSome(snapshot.building),
      ),
    ),
    isInstallActive: Ref.get(snapshotRef).pipe(Effect.map((snapshot) => snapshot.installing)),
    subscribe: stateMutex.withPermits(1)(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        return { latest: yield* Ref.get(stateRef), changes: Stream.fromSubscription(subscription) };
      }),
    ),
    emitState,
    disabledReason: Ref.get(snapshotRef).pipe(
      Effect.map((snapshot) => Option.fromNullishOr(snapshot.disabledMessage)),
    ),
    configure: Effect.gen(function* () {
      if ((yield* Ref.get(snapshotRef)).disabledMessage !== null) return;
      yield* Effect.sync(() =>
        NodeFS.mkdirSync(config.deployDirectory, { recursive: true, mode: 0o700 }),
      );
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const watcher = NodeFS.watch(
            config.deployDirectory,
            { persistent: false },
            consumeDeployRequest,
          );
          watcher.on("error", () => {});
          consumeDeployRequest();
          return watcher;
        }),
        (watcher) => Effect.sync(() => watcher.close()),
      );
      yield* config.onPowerEvent("on-ac", () => runFork(maybeAutoBuild));
      yield* config.onPowerEvent("resume", () =>
        runFork(Effect.sleep(STARTUP_DELAY).pipe(Effect.andThen(check("resume")))),
      );
      // Under the build lock, so a deploy that arrives first cannot lose its build to the sweep.
      yield* buildLock
        .withPermits(1)(restoreReady)
        .pipe(
          Effect.catchTags({
            ForkUpdateError: (error) =>
              logWarning("could not restore a staged fork update", { message: error.message }),
          }),
          Effect.andThen(Effect.sleep(STARTUP_DELAY)),
          Effect.andThen(check("startup")),
          Effect.andThen(
            Effect.forever(Effect.sleep(POLL_INTERVAL).pipe(Effect.andThen(check("poll")))),
          ),
          Effect.forkScoped,
        );
    }),
    setChannel: Effect.fn("DesktopForkUpdates.setChannel")(function* () {
      return yield* Ref.get(stateRef);
    }),
    check,
    download,
    install: install(undefined),
    installPrepared: install,
  });
});

const commandEnvironment = (host: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    COMMAND_ENV_NAMES.flatMap((name) => (host[name] === undefined ? [] : [[name, host[name]]])),
  ),
  GIT_TERMINAL_PROMPT: "0",
});

export const layer = Layer.effect(
  DesktopUpdates.DesktopUpdates,
  Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const electronWindow = yield* ElectronWindow.ElectronWindow;
    const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
    const shellEnvironment = yield* DesktopShellEnvironment.DesktopShellEnvironment;
    // Shell discovery patches this object with the login shell's PATH.
    const host = yield* HostProcess.Environment;
    return yield* make({
      appVersion: environment.appVersion,
      runtimeInfo: environment.runtimeInfo,
      supported: environment.isPackaged && environment.platform === "darwin",
      infoPlistPath: NodePath.join(environment.resourcesPath, "..", "Info.plist"),
      deployDirectory: DesktopForkDeploy.deployDirectory(environment.stateDir),
      logPath: NodePath.join(environment.logDir, "fork-deploy.log"),
      commandEnvironment: shellEnvironment.awaitDiscovery.pipe(
        Effect.andThen(Effect.sync(() => commandEnvironment(host))),
      ),
      onBattery: powerMonitor.isOnBatteryPower,
      onPowerEvent: powerMonitor.onSimpleEvent,
      publish: (state) => electronWindow.sendAll(IpcChannels.UPDATE_STATE_CHANNEL, state),
    });
  }),
);
