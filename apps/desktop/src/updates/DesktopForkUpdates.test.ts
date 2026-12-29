// @effect-diagnostics nodeBuiltinImport:off - The test builds real git repositories and a stand-in build script.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as DesktopForkUpdates from "./DesktopForkUpdates.ts";

// The user's global hooks must not run in these throwaway repositories.
const gitEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "core.hooksPath",
  GIT_CONFIG_VALUE_0: "/dev/null",
};

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, env: gitEnv, encoding: "utf8" },
  ).trim();

const commit = (cwd: string, subject: string) => {
  git(cwd, "commit", "--quiet", "--allow-empty", "-m", subject);
  return git(cwd, "rev-parse", "HEAD");
};

// main: A <- B (pushed) <- C (local only); side: A <- D.
const makeFixture = () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-updates-"));
  const source = NodePath.join(root, "source");
  const origin = NodePath.join(root, "origin.git");
  NodeFS.mkdirSync(source);
  git(source, "init", "--quiet", "--initial-branch=main");
  const a = commit(source, "A");
  const b = commit(source, "B");
  git(root, "init", "--quiet", "--bare", origin);
  git(source, "remote", "add", "origin", origin);
  git(source, "push", "--quiet", "origin", "main");
  const c = commit(source, "C");
  git(source, "checkout", "--quiet", "-b", "side", a);
  const d = commit(source, "D");
  git(source, "checkout", "--quiet", "main");

  const builds = NodePath.join(root, "builds");
  NodeFS.mkdirSync(NodePath.join(source, "scripts"));
  NodeFS.writeFileSync(
    NodePath.join(source, "scripts", "fork-deploy.sh"),
    [
      'echo "$2" >>"$BUILDS"',
      'mkdir -p "$3/T3 Code (Fork).app"',
      'printf \'{"commit":"%s","version":"1.0.0-%s","shell":"s","helper":"/helper"}\' "$2" "${2:0:7}" >"$3/build.json"',
    ].join("\n"),
  );
  const deployDirectory = NodePath.join(root, "fork-deploy");
  NodeFS.mkdirSync(deployDirectory);
  const infoPlistPath = NodePath.join(root, "Info.plist");

  const stage = (name: string, built: string) => {
    const dir = NodePath.join(deployDirectory, name);
    NodeFS.mkdirSync(NodePath.join(dir, "T3 Code (Fork).app"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(dir, "build.json"),
      JSON.stringify({ commit: built, version: "1.0.0", shell: "s", helper: "/helper" }),
    );
    return dir;
  };

  const makeUpdates = (options: { readonly installed: string; readonly onBattery: boolean }) => {
    NodeFS.writeFileSync(
      infoPlistPath,
      `<dict><key>T3ForkCommit</key><string>${options.installed}</string><key>T3ForkSource</key><string>${source}</string></dict>`,
    );
    return DesktopForkUpdates.make({
      appVersion: "1.0.0",
      runtimeInfo: { hostArch: "arm64", appArch: "arm64", runningUnderArm64Translation: false },
      supported: true,
      infoPlistPath,
      deployDirectory,
      logPath: NodePath.join(root, "fork-deploy.log"),
      commandEnvironment: Effect.succeed({ ...gitEnv, BUILDS: builds }),
      onBattery: Effect.succeed(options.onBattery),
      onPowerEvent: () => Effect.void,
      publish: () => Effect.void,
    });
  };

  const builtCommits = () =>
    NodeFS.existsSync(builds) ? NodeFS.readFileSync(builds, "utf8").trim().split("\n") : [];

  return { a, b, c, d, stage, makeUpdates, builtCommits };
};

const firstState = (
  changes: Stream.Stream<DesktopUpdateState>,
  status: DesktopUpdateState["status"],
) =>
  changes.pipe(
    Stream.filter((state) => state.status === status),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

describe("DesktopForkUpdates", () => {
  it.effect("offers origin/main only when it has commits the installed build lacks", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = makeFixture();
        const cases = [
          { installed: fixture.a, status: "available", items: ["B"] },
          { installed: fixture.b, status: "up-to-date", items: [] },
          // An agent's unpushed deploy is not rolled back to the commit it was built on.
          { installed: fixture.c, status: "up-to-date", items: [] },
          { installed: fixture.d, status: "up-to-date", items: [] },
        ] as const;
        for (const testCase of cases) {
          const updates = yield* fixture.makeUpdates({
            installed: testCase.installed,
            onBattery: true,
          });
          const { state } = yield* updates.check("test");
          expect({
            status: state.status,
            items: state.releaseNotes.flatMap((note) => note.items),
          }).toEqual({ status: testCase.status, items: testCase.items });
        }
        expect(fixture.builtCommits()).toEqual([]);
      }),
    ),
  );

  it.effect("builds the offered commit on AC power, once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = makeFixture();
        const updates = yield* fixture.makeUpdates({ installed: fixture.a, onBattery: false });
        const { changes } = yield* updates.subscribe;
        yield* updates.check("test");
        const downloaded = yield* firstState(changes, "downloaded");
        expect(downloaded.downloadedVersion).toBe(fixture.b.slice(0, 10));
        expect((yield* updates.download).completed).toBe(true);
        expect(fixture.builtCommits()).toEqual([fixture.b]);
      }),
    ),
  );

  it.effect("offers a build staged before a restart and removes stale ones", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = makeFixture();
        const stale = fixture.stage("ready-1", fixture.a);
        fixture.stage("ready-2", fixture.b);
        const updates = yield* fixture.makeUpdates({ installed: fixture.a, onBattery: true });
        const { changes } = yield* updates.subscribe;
        yield* updates.configure;
        const downloaded = yield* firstState(changes, "downloaded");
        expect(downloaded.downloadedVersion).toBe(fixture.b.slice(0, 10));
        expect(NodeFS.existsSync(stale)).toBe(false);
      }),
    ),
  );
});
