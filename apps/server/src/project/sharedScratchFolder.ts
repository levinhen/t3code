import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ManagedProjectFolders, ScratchFolderError } from "./ManagedProjectFolders.ts";

/**
 * No project threads all run in the scratch root instead of a folder each, so the agents' own
 * apps (Codex, Claude Code) list one folder for them rather than one per thread.
 */
export const shareScratchFolder = <E, R>(upstream: Layer.Layer<ManagedProjectFolders, E, R>) =>
  Layer.effect(
    ManagedProjectFolders,
    Effect.gen(function* () {
      const folders = yield* ManagedProjectFolders;
      const fileSystem = yield* FileSystem.FileSystem;
      return ManagedProjectFolders.of({
        ...folders,
        // None runs the thread at the project's root, which may have been deleted since.
        folderForThread: Effect.fn("ManagedProjectFolders.sharedFolderForThread")(
          function* (input) {
            if (!(yield* folders.isScratchProject(input.projectId))) return Option.none<string>();
            const root = yield* folders.scratchRoot;
            if (Option.isSome(root)) {
              yield* fileSystem
                .makeDirectory(root.value, { recursive: true })
                .pipe(Effect.mapError((cause) => new ScratchFolderError({ folder: root.value, cause })));
            }
            return Option.none<string>();
          },
        ),
      });
    }),
  ).pipe(Layer.provide(upstream));
