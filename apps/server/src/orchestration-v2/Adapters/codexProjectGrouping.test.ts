import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { assignCodexProject } from "./codexProjectGrouping.ts";

interface FakeProject {
  readonly id: string;
  readonly roots: ReadonlyArray<{ readonly path: string }>;
}

const fakeCodex = (projects: ReadonlyArray<FakeProject>) => {
  const assigned: Array<readonly [unknown, unknown]> = [];
  const methods: Array<string> = [];
  const request = (method: string, payload?: unknown) =>
    Effect.sync(() => {
      methods.push(method);
      const params = (payload ?? {}) as Record<string, unknown>;
      if (method === "project/list") return { data: projects, nextCursor: null };
      if (method === "thread/metadata/update") assigned.push([params.threadId, params.projectId]);
      return {};
    });
  return { request, assigned, methods };
};

it.effect("puts worktree and No project threads in the Codex project holding their folder", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const tmp = yield* fileSystem.makeTempDirectoryScoped();
    const baseDir = `${tmp}/t3`;
    const adminDir = `${tmp}/code/repo/.git/worktrees/t3-abc`;
    const worktree = `${baseDir}/worktrees/repo/t3-abc-0123456789abcdef`;
    yield* fileSystem.makeDirectory(adminDir, { recursive: true });
    yield* fileSystem.writeFileString(`${adminDir}/commondir`, "../..\n");
    yield* fileSystem.makeDirectory(worktree, { recursive: true });
    yield* fileSystem.writeFileString(`${worktree}/.git`, `gitdir: ${adminDir}\n`);
    yield* fileSystem.makeDirectory(`${baseDir}/scratch/2026-12-07-e562e839`, { recursive: true });

    // The repository sits inside a broader project, as Codex users often add a parent folder.
    const codex = fakeCodex([
      { id: "code", roots: [{ path: `${tmp}/code` }] },
      { id: "scratch", roots: [{ path: `${baseDir}/scratch` }] },
    ]);
    const assign = (nativeThreadId: string, cwd: string) =>
      assignCodexProject({
        request: codex.request,
        fileSystem,
        baseDir,
        nativeThreadId,
        cwd,
      });
    yield* assign("worktree-thread", worktree);
    yield* assign("scratch-thread", `${baseDir}/scratch`);
    yield* assign("legacy-scratch-thread", `${baseDir}/scratch/2026-12-07-e562e839`);
    const requestsBeforePlainFolder = codex.methods.length;
    yield* assign("plain-folder-thread", `${tmp}/elsewhere`);

    assert.equal(codex.methods.length, requestsBeforePlainFolder);
    assert.deepEqual(codex.assigned, [
      ["worktree-thread", "code"],
      ["scratch-thread", "scratch"],
      ["legacy-scratch-thread", "scratch"],
    ]);

    const withoutProjects = fakeCodex([]);
    yield* assignCodexProject({
      request: withoutProjects.request,
      fileSystem,
      baseDir,
      nativeThreadId: "unfiled-scratch-thread",
      cwd: `${baseDir}/scratch`,
    });
    assert.deepEqual(withoutProjects.methods, ["project/list"]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
