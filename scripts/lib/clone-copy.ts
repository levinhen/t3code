import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/**
 * Clones `source` to a new `destination` on macOS instead of running `copy`. Node's own copies
 * write every byte again there, even with COPYFILE_FICLONE.
 */
export const cloneOnMac =
  (source: string, destination: string) =>
  <E, R>(copy: Effect.Effect<void, E, R>) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      // cp would copy into an existing folder instead of over it.
      if ((yield* HostProcess.Platform) === "darwin" && !(yield* fs.exists(destination))) {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const exitCode = yield* spawner
          .exitCode(ChildProcess.make("/bin/cp", ["-Rc", source, destination]))
          .pipe(Effect.orElseSucceed(() => -1));
        if (Number(exitCode) === 0) return;
      }
      yield* copy;
    });
