// @effect-diagnostics nodeBuiltinImport:off - A private directory and a detached helper shared with scripts/fork-desktop-install.sh.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as ElectronApp from "../electron/ElectronApp.ts";
import { getDesktopOrigin } from "../electron/ElectronProtocol.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";
import * as DesktopState from "./DesktopState.ts";

// The Fork app installs builds that scripts/fork-desktop-install.sh asks for, rather than the script
// quitting and replacing it: the install then outlives the agent turn that started it, and macOS
// sees the app replace itself.
const PROTOCOL_VERSION = 1;
const HOT_SWAP_REQUEST_TTL_MS = 2 * 60 * 1_000;
const RESTORE_TTL_MS = 5 * 60 * 1_000;

const { logInfo, logWarning } = makeComponentLogger("fork-deploy");

const InstallRequest = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.NonEmptyString,
    helper: Schema.NonEmptyString,
    bundle: Schema.NonEmptyString,
  }),
);
const decodeInstallRequest = Schema.decodeUnknownOption(InstallRequest);

const RestoreFile = Schema.fromJsonString(
  Schema.Struct({ url: Schema.String, expiresAt: Schema.Number }),
);
const decodeRestoreFile = Schema.decodeUnknownOption(RestoreFile);
const encodeRestoreFile = Schema.encodeSync(RestoreFile);

const AppFile = Schema.fromJsonString(
  Schema.Struct({ protocol: Schema.Number, pid: Schema.Number, version: Schema.String }),
);
const encodeAppFile = Schema.encodeSync(AppFile);

const deployDirectory = (stateDir: string) => NodePath.join(stateDir, "fork-deploy");

const writeFileAtomic = (path: string, text: string) => {
  NodeFS.writeFileSync(`${path}.pending`, text, { mode: 0o600 });
  NodeFS.renameSync(`${path}.pending`, path);
};

const readAndRemove = (path: string): string | undefined => {
  try {
    const text = NodeFS.readFileSync(path, "utf8");
    NodeFS.rmSync(path, { force: true });
    return text;
  } catch {
    return undefined;
  }
};

/** The page the main window showed when a deploy quit the app, taken once by the next launch. */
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

export const watchInstallRequests = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  // The provider keeper that hands turns over exists only on macOS, and only packaged builds install.
  if (!environment.isPackaged || environment.platform !== "darwin") return;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const state = yield* DesktopState.DesktopState;
  const hostEnvironment = yield* HostProcess.Environment;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const directory = deployDirectory(environment.stateDir);
  const requestPath = NodePath.join(directory, "request.json");
  const origin = getDesktopOrigin(environment.isDevelopment);
  const installing = yield* Ref.make(false);

  // Same "<ok|error> <message>" line the script's apply step leaves for the script that asked.
  const refuse = (id: string, message: string) =>
    Effect.sync(() =>
      writeFileAtomic(NodePath.join(directory, `result-${id}`), `error ${message}\n`),
    ).pipe(Effect.andThen(logWarning("refused an install request", { id, message })));

  const install = Effect.fn("desktop.forkDeploy.install")(function* (
    request: typeof InstallRequest.Type,
  ) {
    if ((yield* Ref.get(state.quitting)) || (yield* Ref.getAndSet(installing, true))) {
      return yield* refuse(request.id, "The app is already quitting or installing.");
    }
    if (!NodeFS.existsSync(request.helper) || !NodeFS.existsSync(request.bundle)) {
      yield* Ref.set(installing, false);
      return yield* refuse(request.id, "The install request names missing files.");
    }
    const main = yield* electronWindow.main;
    const url = Option.match(main, {
      onNone: () => "",
      onSome: (window) => (window.isDestroyed() ? "" : window.webContents.getURL()),
    });
    const now = yield* Clock.currentTimeMillis;
    yield* Effect.sync(() => {
      if (url.startsWith(`${origin}/`)) {
        writeFileAtomic(
          NodePath.join(directory, "restore.json"),
          encodeRestoreFile({ url, expiresAt: now + RESTORE_TTL_MS }),
        );
      }
      // The quitting server reads this and leaves its running agent turns to the next server.
      const keeperDirectory = NodePath.join(environment.stateDir, "provider-keeper");
      NodeFS.mkdirSync(keeperDirectory, { recursive: true, mode: 0o700 });
      writeFileAtomic(
        NodePath.join(keeperDirectory, "hot-swap"),
        String(now + HOT_SWAP_REQUEST_TTL_MS),
      );
      const log = NodeFS.openSync(NodePath.join(environment.logDir, "fork-deploy.log"), "a");
      try {
        // Detached, so it outlives this process and replaces the bundle once the app has quit.
        const child = NodeChildProcess.spawn(
          "/bin/bash",
          [request.helper, "apply", request.bundle, request.id, String(process.pid)],
          {
            cwd: "/",
            detached: true,
            stdio: ["ignore", log, log],
            env: {
              PATH: hostEnvironment.PATH,
              HOME: hostEnvironment.HOME,
              TMPDIR: hostEnvironment.TMPDIR,
            },
          },
        );
        child.on("error", () => {});
        child.unref();
      } finally {
        NodeFS.closeSync(log);
      }
    });
    yield* logInfo("installing a fork build", { id: request.id, bundle: request.bundle });
    yield* electronApp.quit;
  });

  const consumeRequest = () => {
    const text = readAndRemove(requestPath);
    if (text === undefined) return;
    const request = decodeInstallRequest(text);
    runFork(
      // The id names the result file, here and in the script's apply step.
      Option.isNone(request) || !/^[\w-]+$/.test(request.value.id)
        ? logWarning("ignored an unreadable install request")
        : install(request.value).pipe(
            Effect.catchCause((cause) =>
              logWarning("fork install request failed", { cause }).pipe(
                Effect.andThen(Ref.set(installing, false)),
                Effect.andThen(refuse(request.value.id, "The app could not start the install.")),
              ),
            ),
          ),
    );
  };

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
      // A request written for an earlier run of the app is stale.
      NodeFS.rmSync(requestPath, { force: true });
      const watcher = NodeFS.watch(directory, { persistent: false }, consumeRequest);
      watcher.on("error", () => {});
      writeFileAtomic(
        NodePath.join(directory, "app.json"),
        encodeAppFile({
          protocol: PROTOCOL_VERSION,
          pid: process.pid,
          version: environment.appVersion,
        }),
      );
      return watcher;
    }),
    (watcher) => Effect.sync(() => watcher.close()),
  );
});
