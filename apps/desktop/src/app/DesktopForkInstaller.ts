// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - Watches the request directory, drains the backend, and runs the install script's steps.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import type { DesktopBackendInstance } from "../backend/DesktopBackendManager.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronProtocol from "../electron/ElectronProtocol.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopAppActivation from "./DesktopAppActivation.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopForkDeploy from "./DesktopForkDeploy.ts";
import * as DesktopLifecycle from "./DesktopLifecycle.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";
import * as DesktopState from "./DesktopState.ts";

// The app, not the script, installs, so the install outlives the agent turn that asked for it. Only
// a build with this app's desktop shell (Electron and main process code) can run under this main
// process; any other build needs the app to quit. From protocol 3 the app also builds the commits
// scripts/fork-deploy.sh asks for (DesktopForkUpdates.ts).
const PROTOCOL_VERSION = 3;
const HOT_SWAP_REQUEST_TTL_MS = 2 * 60 * 1_000;
const BACKEND_READY_TIMEOUT = Duration.minutes(2);
const RENDERER_READY_TIMEOUT = Duration.minutes(1);
const BACKEND_DRAIN_TIMEOUT_MS = 35_000;
const SLEEP_BRIDGE_SECONDS = 180;

const { logInfo, logWarning } = makeComponentLogger("fork-installer");

const InstallRequest = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.NonEmptyString,
    helper: Schema.NonEmptyString,
    bundle: Schema.NonEmptyString,
    version: Schema.optionalKey(Schema.String),
    shell: Schema.optionalKey(Schema.String),
  }),
);
const decodeInstallRequest = Schema.decodeUnknownOption(InstallRequest);

const AppFile = Schema.fromJsonString(
  Schema.Struct({
    protocol: Schema.Number,
    pid: Schema.Number,
    version: Schema.String,
    shell: Schema.String,
  }),
);
const encodeAppFile = Schema.encodeSync(AppFile);

// The install script stamps the shell fingerprint into Info.plist.
const readOwnShell = (resourcesPath: string): string => {
  try {
    const plist = NodeFS.readFileSync(NodePath.join(resourcesPath, "..", "Info.plist"), "utf8");
    return /<key>T3ForkShell<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] ?? "";
  } catch {
    return "";
  }
};

export const watchInstallRequests = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  // The provider keeper that hands turns over exists only on macOS, and only packaged builds install.
  if (!environment.isPackaged || environment.platform !== "darwin") return;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const electronProtocol = yield* ElectronProtocol.ElectronProtocol;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const activation = yield* DesktopAppActivation.DesktopAppActivation;
  const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
  const backendPool = yield* DesktopBackendPool.DesktopBackendPool;
  const state = yield* DesktopState.DesktopState;
  const hostEnvironment = yield* HostProcess.Environment;
  const runFork = Effect.runForkWith(
    yield* Effect.context<DesktopLifecycle.DesktopLifecycleRuntimeServices>(),
  );
  const directory = DesktopForkDeploy.deployDirectory(environment.stateDir);
  const requestPath = NodePath.join(directory, "request.json");
  const origin = ElectronProtocol.getDesktopOrigin(environment.isDevelopment);
  const ownShell = readOwnShell(environment.resourcesPath);
  const installing = yield* Ref.make(false);

  const writeAppFile = (version: string) =>
    DesktopForkDeploy.writeFileAtomic(
      NodePath.join(directory, "app.json"),
      encodeAppFile({ protocol: PROTOCOL_VERSION, pid: process.pid, version, shell: ownShell }),
    );

  // Same "<ok|error> <message>" line the script's apply step leaves for the script that asked.
  const finish = (id: string, status: "ok" | "error", message: string) =>
    Effect.sync(() =>
      DesktopForkDeploy.writeFileAtomic(
        NodePath.join(directory, `result-${id}`),
        `${status} ${message}\n`,
      ),
    ).pipe(
      Effect.andThen(
        status === "ok"
          ? logInfo("fork install finished", { id, message })
          : logWarning("fork install failed", { id, message }),
      ),
    );

  // The stopping server reads this and leaves its running agent turns to the next server.
  const requestHotSwap = Effect.gen(function* () {
    const expiresAt = (yield* Clock.currentTimeMillis) + HOT_SWAP_REQUEST_TTL_MS;
    yield* Effect.sync(() => {
      const keeperDirectory = NodePath.join(environment.stateDir, "provider-keeper");
      NodeFS.mkdirSync(keeperDirectory, { recursive: true, mode: 0o700 });
      DesktopForkDeploy.writeFileAtomic(
        NodePath.join(keeperDirectory, "hot-swap"),
        String(expiresAt),
      );
    });
  });

  // The backend's sleep hold (caffeinate -w <backend pid>) ends with the old backend, and an idle
  // Mac sleeps in the seconds before the next backend holds again. Detached, so it outlives a quit.
  const bridgeSleepHold = Effect.sync(() => {
    const child = NodeChildProcess.spawn(
      "/usr/bin/caffeinate",
      ["-i", "-t", String(SLEEP_BRIDGE_SECONDS)],
      { detached: true, stdio: "ignore" },
    );
    child.on("error", () => {});
    child.unref();
  });

  const spawnHelper = (args: ReadonlyArray<string>, options: { readonly detached: boolean }) => {
    const log = NodeFS.openSync(NodePath.join(environment.logDir, "fork-deploy.log"), "a");
    try {
      const child = NodeChildProcess.spawn("/bin/bash", args, {
        cwd: "/",
        detached: options.detached,
        stdio: ["ignore", log, log],
        env: {
          PATH: hostEnvironment.PATH,
          HOME: hostEnvironment.HOME,
          TMPDIR: hostEnvironment.TMPDIR,
        },
      });
      return child;
    } finally {
      NodeFS.closeSync(log);
    }
  };

  // Ask the running server to finish in-flight MCP calls before SIGTERM cuts them.
  const drainBackend = Effect.fn("desktop.forkInstaller.drainBackend")(function* (
    backend: DesktopBackendInstance,
  ) {
    const { activePid } = yield* backend.snapshot;
    if (Option.isNone(activePid)) return;
    const pid = activePid.value;
    const socketPath = DesktopForkDeploy.drainSocketPath(environment.stateDir, pid);
    const startedAt = yield* Clock.currentTimeMillis;
    const outcome = yield* Effect.callback<{ readonly reply: string; readonly skipped: boolean }>(
      (resume) => {
        let settled = false;
        let buffer = "";
        const socket = NodeNet.connect(socketPath);
        socket.setEncoding("utf8");
        const finish = (reply: string, skipped: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          socket.destroy();
          resume(Effect.succeed({ reply, skipped }));
        };
        const timer = setTimeout(() => finish("timeout", false), BACKEND_DRAIN_TIMEOUT_MS);
        timer.unref();
        socket.on("data", (chunk: string) => {
          buffer += chunk;
          const newline = buffer.indexOf("\n");
          if (newline !== -1) finish(buffer.slice(0, newline), false);
        });
        socket.once("end", () => finish(buffer.trim(), false));
        socket.once("error", () => finish("", true));
        return Effect.sync(() => {
          clearTimeout(timer);
          socket.destroy();
        });
      },
    );
    if (outcome.skipped) return;
    const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;
    yield* logInfo("drained MCP requests before hot swap", {
      pid,
      elapsedMs,
      reply: outcome.reply,
    });
  });

  const installByRelaunch = Effect.fn("desktop.forkInstaller.installByRelaunch")(function* (
    request: typeof InstallRequest.Type,
    url: Option.Option<string>,
    backend: DesktopBackendInstance,
  ) {
    if (Option.isSome(url))
      yield* DesktopForkDeploy.saveRestoreUrl(environment.stateDir, url.value);
    yield* requestHotSwap;
    yield* bridgeSleepHold;
    yield* drainBackend(backend);
    yield* Effect.sync(() => {
      // Detached, so it outlives this process and replaces the bundle once the app has quit.
      const child = spawnHelper(
        [request.helper, "apply", request.bundle, request.id, String(process.pid)],
        { detached: true },
      );
      child.on("error", () => {});
      child.unref();
    });
    yield* logInfo("installing a fork build by restarting", { id: request.id });
    yield* electronApp.quit;
  });

  const installWarm = Effect.fn("desktop.forkInstaller.installWarm")(function* (
    request: typeof InstallRequest.Type,
    url: string,
    backend: DesktopBackendInstance,
  ) {
    const version = request.version ?? "the new build";
    yield* logInfo("installing a fork build warm", { id: request.id });
    // Backs up the database, moves the new build's web assets into place, and swaps the bundle.
    // This process and the old backend keep running from the files they already opened.
    const swapped = yield* Effect.callback<boolean>((resume) => {
      const child = spawnHelper([request.helper, "swap", request.bundle, request.id], {
        detached: false,
      });
      child.once("error", () => resume(Effect.succeed(false)));
      child.once("exit", (code) => resume(Effect.succeed(code === 0)));
    });
    if (!swapped) {
      yield* Ref.set(installing, false);
      return yield* finish(
        request.id,
        "error",
        "Could not swap the app bundle; see fork-deploy.log.",
      );
    }
    yield* requestHotSwap;
    yield* bridgeSleepHold;
    yield* drainBackend(backend);
    yield* backend.stop();
    yield* backend.start;
    if (yield* backend.waitForReady(BACKEND_READY_TIMEOUT)) {
      // Electron keeps every archive it read open, by path, until it exits: it would keep serving
      // the replaced app.asar, and a copy of the new one would hold its disk space. The install
      // script extracted the new build's assets as plain files instead, which can be deleted.
      const unserved = yield* electronProtocol.addAssetDirectory(
        NodePath.join(directory, `app-${request.id}`),
      );
      yield* Effect.sync(() => {
        for (const assets of unserved) NodeFS.rmSync(assets, { recursive: true, force: true });
      });
      const replaced = yield* desktopWindow.replaceMain({
        url,
        ready: (window) =>
          activation.awaitRendererReady(window.webContents.id).pipe(
            Effect.timeout(RENDERER_READY_TIMEOUT),
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ),
      });
      if (replaced) {
        yield* Effect.sync(() => writeAppFile(version));
        yield* Ref.set(installing, false);
        return yield* finish(request.id, "ok", `Installed ${version} without restarting the app.`);
      }
    }
    // The backend or the new window did not come up; start the new build from scratch instead.
    yield* DesktopForkDeploy.saveRestoreUrl(environment.stateDir, url);
    yield* requestHotSwap;
    yield* finish(request.id, "ok", `Installed ${version}; the app is restarting.`);
    yield* lifecycle.relaunch("fork install");
  });

  const install = Effect.fn("desktop.forkInstaller.install")(function* (
    request: typeof InstallRequest.Type,
  ) {
    if ((yield* Ref.get(state.quitting)) || (yield* Ref.getAndSet(installing, true))) {
      return yield* finish(request.id, "error", "The app is already quitting or installing.");
    }
    if (!NodeFS.existsSync(request.helper) || !NodeFS.existsSync(request.bundle)) {
      yield* Ref.set(installing, false);
      return yield* finish(request.id, "error", "The install request names missing files.");
    }
    const main = Option.filter(yield* electronWindow.main, (window) => !window.isDestroyed());
    const url = Option.filter(
      Option.map(main, (window) => window.webContents.getURL()),
      (candidate) => candidate.startsWith(`${origin}/`),
    );
    const backend = yield* backendPool.primary;
    const warm =
      ownShell !== "" &&
      request.shell === ownShell &&
      Option.isSome(url) &&
      Option.exists(main, (window) => !window.isFullScreen()) &&
      Option.isSome(yield* backend.currentConfig);
    if (warm && Option.isSome(url)) return yield* installWarm(request, url.value, backend);
    return yield* installByRelaunch(request, url, backend);
  });

  const consumeRequest = () => {
    const text = DesktopForkDeploy.readAndRemove(requestPath);
    if (text === undefined) return;
    const request = decodeInstallRequest(text);
    runFork(
      // The id names files, here and in the script's steps.
      Option.isNone(request) || !/^[\w-]+$/.test(request.value.id)
        ? logWarning("ignored an unreadable install request")
        : install(request.value).pipe(
            Effect.catchCause((cause) =>
              logWarning("fork install request failed", { cause }).pipe(
                Effect.andThen(Ref.set(installing, false)),
                Effect.andThen(finish(request.value.id, "error", "The app could not install it.")),
              ),
            ),
          ),
    );
  };

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
      // Requests and extracted assets are for an earlier run of the app; builds before extraction
      // left whole app.asar clones.
      for (const name of NodeFS.readdirSync(directory)) {
        if (name === "request.json" || /^app-[\w-]+(\.asar)?$/.test(name)) {
          NodeFS.rmSync(NodePath.join(directory, name), { recursive: true, force: true });
        }
      }
      const watcher = NodeFS.watch(directory, { persistent: false }, consumeRequest);
      watcher.on("error", () => {});
      writeAppFile(environment.appVersion);
      return watcher;
    }),
    (watcher) => Effect.sync(() => watcher.close()),
  );
});
