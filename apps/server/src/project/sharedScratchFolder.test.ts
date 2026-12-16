import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ManagedProjectFolders } from "./ManagedProjectFolders.ts";
import { shareScratchFolder } from "./sharedScratchFolder.ts";

it.effect("runs No project threads in the scratch root instead of a folder each", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const root = `${yield* fileSystem.makeTempDirectoryScoped()}/scratch`;
    const scratchId = ProjectId.make("project:scratch");
    const upstream = Layer.mock(ManagedProjectFolders)({
      scratchRoot: Effect.succeedSome(root),
      isScratchProject: (projectId) => Effect.succeed(projectId === scratchId),
      folderForThread: () => Effect.die("the upstream folder must not be made"),
    });
    const folders = yield* ManagedProjectFolders.pipe(
      Effect.provide(shareScratchFolder(upstream)),
    );

    const scratchFolder = yield* folders.folderForThread({
      projectId: scratchId,
      threadId: ThreadId.make("thread:scratch"),
      text: "Convert these PNGs",
    });
    assert.isTrue(Option.isNone(scratchFolder));
    assert.isTrue(yield* fileSystem.exists(root));

    const otherFolder = yield* folders.folderForThread({
      projectId: ProjectId.make("project:other"),
      threadId: ThreadId.make("thread:other"),
      text: "Hello",
    });
    assert.isTrue(Option.isNone(otherFolder));
  }).pipe(Effect.provide(NodeServices.layer)),
);
