// oxlint-disable effecttsgo/node-builtin-import -- Test builds nested directories and checks removal synchronously.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { makeRemoveTreeOffThread } from "./removeTreeOffThread.ts";

describe("makeRemoveTreeOffThread", () => {
  it.live("removes a directory tree via rm on non-Windows and tolerates missing paths", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "remove-tree-" });
      const target = NodePath.join(root, "tree");
      NodeFS.mkdirSync(NodePath.join(target, "nested", "dir"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(target, "nested", "dir", "file.txt"), "hello");

      const commands: Array<{ readonly command: string; readonly args: ReadonlyArray<string> }> =
        [];
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const spawner = ChildProcessSpawner.make((command) => {
        if (ChildProcess.isStandardCommand(command)) {
          commands.push({ command: command.command, args: command.args.map(String) });
        }
        return delegate.spawn(command);
      });

      const removeTree = yield* makeRemoveTreeOffThread.pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      yield* removeTree(target);
      assert.isFalse(NodeFS.existsSync(target));
      assert.deepStrictEqual(commands, [{ command: "rm", args: ["-rf", "--", target] }]);

      // Removing an already-gone path succeeds without error.
      yield* removeTree(target);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("falls back to FileSystem.remove on Windows", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "remove-tree-win-" });
      const target = NodePath.join(root, "tree");
      NodeFS.mkdirSync(NodePath.join(target, "sub"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(target, "sub", "a.txt"), "x");

      let spawned = 0;
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const spawner = ChildProcessSpawner.make((command) => {
        spawned++;
        return delegate.spawn(command);
      });

      const removeTree = yield* makeRemoveTreeOffThread.pipe(
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      yield* removeTree(target);
      assert.isFalse(NodeFS.existsSync(target));
      assert.strictEqual(spawned, 0);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
