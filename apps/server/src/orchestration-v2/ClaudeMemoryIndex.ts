import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ProjectStore from "./ProjectStore.ts";

export class ClaudeMemoryIndex extends Context.Service<
  ClaudeMemoryIndex,
  {
    /**
     * The `MEMORY.md` Claude Code keeps for the thread's project, for any other provider. Undefined
     * for Claude Code, which loads it itself, and when the project has none.
     */
    readonly forThread: (
      thread: Pick<OrchestrationV2AppThread, "projectId">,
      driverKind: ProviderDriverKind | undefined,
    ) => Effect.Effect<string | undefined>;
  }
>()("t3/orchestration-v2/ClaudeMemoryIndex") {}

/**
 * Claude Code names a project's folder after its root with every other character as `-`. It keys
 * worktrees by the main checkout, as T3's project root does. Roots past 200 characters get a hash
 * suffix this skips, so they find no index.
 */
export const claudeProjectFolderName = (projectRoot: string) =>
  projectRoot.replace(/[^a-zA-Z0-9]/g, "-");

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const home = yield* HostProcess.HomeDirectory;
  const projectsDir = path.join(home, ".claude", "projects");

  return ClaudeMemoryIndex.of({
    forThread: Effect.fn("ClaudeMemoryIndex.forThread")(function* (thread, driverKind) {
      if (driverKind === "claudeAgent") return undefined;
      const project = yield* projects.get(thread.projectId).pipe(Effect.option);
      const root = Option.getOrUndefined(Option.flatten(project))?.workspaceRoot;
      if (root === undefined) return undefined;
      const index = path.join(projectsDir, claudeProjectFolderName(root), "memory", "MEMORY.md");
      return (yield* fs.exists(index).pipe(Effect.orElseSucceed(() => false))) ? index : undefined;
    }),
  });
});

export const layer = Layer.effect(ClaudeMemoryIndex, make);
