// @effect-diagnostics nodeBuiltinImport:off - The test writes the file a deploy leaves behind.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import { takeRestoreUrl } from "./DesktopForkDeploy.ts";

const origin = "t3code://app";

const leaveRestoreFile = (contents: object) => {
  const stateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-deploy-"));
  NodeFS.mkdirSync(NodePath.join(stateDir, "fork-deploy"));
  NodeFS.writeFileSync(
    NodePath.join(stateDir, "fork-deploy", "restore.json"),
    JSON.stringify(contents),
  );
  return stateDir;
};

describe("takeRestoreUrl", () => {
  it.effect("reopens the page a deploy left once", () =>
    Effect.gen(function* () {
      const stateDir = leaveRestoreFile({ url: `${origin}/env/thread`, expiresAt: 60_000 });
      expect(yield* takeRestoreUrl(stateDir, origin)).toEqual(Option.some(`${origin}/env/thread`));
      expect(yield* takeRestoreUrl(stateDir, origin)).toEqual(Option.none());
    }),
  );

  it.effect("ignores a page left too long ago", () =>
    Effect.gen(function* () {
      const stateDir = leaveRestoreFile({ url: `${origin}/env/thread`, expiresAt: 60_000 });
      yield* TestClock.adjust("2 minutes");
      expect(yield* takeRestoreUrl(stateDir, origin)).toEqual(Option.none());
    }),
  );

  it.effect("ignores a page outside the app", () =>
    Effect.gen(function* () {
      const stateDir = leaveRestoreFile({ url: "https://example.com/", expiresAt: 60_000 });
      expect(yield* takeRestoreUrl(stateDir, origin)).toEqual(Option.none());
    }),
  );
});
