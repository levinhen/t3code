import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

/**
 * Removes a directory tree in a child `rm` process so large checkouts never saturate Node's
 * libuv fs thread pool. Falls back to `FileSystem.remove` on Windows or if spawning fails.
 */
export const makeRemoveTreeOffThread = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  return Effect.fn("removeTreeOffThread")(function* (target: string) {
    if (platform !== "win32") {
      const exitCode = yield* Effect.scoped(
        spawner
          .spawn(
            ChildProcess.make("rm", ["-rf", "--", target], {
              stdin: "ignore",
              stdout: "ignore",
              stderr: "ignore",
            }),
          )
          .pipe(Effect.flatMap((child) => child.exitCode)),
      ).pipe(Effect.orElseSucceed(() => -1));
      if (exitCode === 0) return;
    }
    yield* fileSystem.remove(target, { recursive: true, force: true });
  });
});
