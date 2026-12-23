import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { cloneOnMac } from "./clone-copy.ts";

const makeTree = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-clone-copy-" });
  const source = path.join(root, "source");
  yield* fs.makeDirectory(path.join(source, "bin"), { recursive: true });
  yield* fs.writeFileString(path.join(source, "bin/tool"), "tool");
  yield* fs.chmod(path.join(source, "bin/tool"), 0o755);
  return { fs, path, source, destination: path.join(root, "destination") };
});

it.layer(NodeServices.layer)("cloneOnMac", (it) => {
  it.effect.runIf(HostProcess.Platform.defaultValue() === "darwin")(
    "clones a tree without running the copy",
    () =>
      Effect.gen(function* () {
        const { fs, path, source, destination } = yield* makeTree;
        yield* fs.symlink("bin/tool", path.join(source, "link"));

        yield* Effect.die("ran the copy").pipe(cloneOnMac(source, destination));

        assert.equal(yield* fs.readFileString(path.join(destination, "bin/tool")), "tool");
        assert.equal((yield* fs.stat(path.join(destination, "bin/tool"))).mode & 0o777, 0o755);
        assert.equal(yield* fs.readLink(path.join(destination, "link")), "bin/tool");
      }).pipe(Effect.scoped),
  );

  it.effect("merges into an existing folder with the copy", () =>
    Effect.gen(function* () {
      const { fs, path, source, destination } = yield* makeTree;
      yield* fs.makeDirectory(destination);

      yield* fs.copy(source, destination).pipe(cloneOnMac(source, destination));

      assert.deepEqual(yield* fs.readDirectory(destination), ["bin"]);
      assert.equal(yield* fs.readFileString(path.join(destination, "bin/tool")), "tool");
    }).pipe(Effect.scoped),
  );

  it.effect("runs the copy on other platforms", () =>
    Effect.gen(function* () {
      const { fs, source, destination } = yield* makeTree;
      let copied = false;

      yield* Effect.sync(() => {
        copied = true;
      }).pipe(cloneOnMac(source, destination));

      assert.isTrue(copied);
      assert.isFalse(yield* fs.exists(destination));
    }).pipe(Effect.provideService(HostProcess.Platform, "linux"), Effect.scoped),
  );
});
