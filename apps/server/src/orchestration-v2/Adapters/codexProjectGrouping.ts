import * as NodePath from "@effect/platform-node/NodePath";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as CodexErrors from "effect-codex-app-server/errors";

import { parseGitfileTarget } from "../../project/worktreeContainer.ts";

const decodeProjectPage = Schema.decodeUnknownEffect(
  Schema.Struct({
    data: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        roots: Schema.Array(Schema.Struct({ path: Schema.String })),
      }),
    ),
    nextCursor: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);

type CodexRequest = (
  method: string,
  payload?: unknown,
) => Effect.Effect<unknown, CodexErrors.CodexAppServerError>;

const MAX_PROJECT_PAGES = 20;

const isInside = (path: Path.Path, root: string, target: string) => {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
};

/** The main checkout of a linked worktree, or the folder itself. */
const mainCheckout = Effect.fnUntraced(function* (
  fileSystem: FileSystem.FileSystem,
  folder: string,
) {
  const path = yield* Path.Path;
  return yield* fileSystem.readFileString(path.join(folder, ".git")).pipe(
    Effect.flatMap((pointer) => {
      const gitDir = parseGitfileTarget(pointer);
      if (gitDir === undefined) return Effect.succeed(folder);
      const worktreeGitDir = path.resolve(folder, gitDir);
      return fileSystem.readFileString(path.join(worktreeGitDir, "commondir")).pipe(
        Effect.map((commonDir) => {
          const common = path.resolve(worktreeGitDir, commonDir.trim());
          return path.basename(common) === ".git" ? path.dirname(common) : folder;
        }),
      );
    }),
    Effect.orElseSucceed(() => folder),
  );
});

/**
 * The folder whose Codex project should hold a thread: the scratch root for No project threads,
 * the main checkout for a worktree. Codex already places other threads by their own folder.
 */
const projectAnchor = Effect.fnUntraced(function* (
  fileSystem: FileSystem.FileSystem,
  scratchRoot: string,
  cwd: string,
) {
  const path = yield* Path.Path;
  if (isInside(path, scratchRoot, cwd)) {
    return scratchRoot;
  }
  const checkout = yield* mainCheckout(fileSystem, cwd);
  return checkout === cwd ? undefined : checkout;
});

/** The project whose root holds `folder`, preferring the deepest root, as Codex lists them. */
const findProject = Effect.fnUntraced(function* (request: CodexRequest, folder: string) {
  const path = yield* Path.Path;
  let found: { readonly id: string; readonly depth: number } | undefined;
  let cursor: string | null | undefined;
  for (let page = 0; page < MAX_PROJECT_PAGES; page++) {
    const response = yield* request("project/list", cursor ? { cursor } : {}).pipe(
      Effect.flatMap(decodeProjectPage),
    );
    for (const project of response.data) {
      for (const root of project.roots) {
        const resolved = path.resolve(root.path);
        if (
          isInside(path, resolved, folder) &&
          (found === undefined || resolved.length > found.depth)
        ) {
          found = { id: project.id, depth: resolved.length };
        }
      }
    }
    cursor = response.nextCursor;
    if (!cursor) break;
  }
  return found?.id;
});

export const assignCodexProject = Effect.fnUntraced(function* (input: {
  readonly request: CodexRequest;
  readonly fileSystem: FileSystem.FileSystem;
  readonly baseDir: string;
  readonly nativeThreadId: string;
  readonly cwd: string;
}) {
  const path = yield* Path.Path;
  const anchor = yield* projectAnchor(
    input.fileSystem,
    path.resolve(input.baseDir, "scratch"),
    path.resolve(input.cwd),
  );
  if (anchor === undefined) return;
  const projectId = yield* findProject(input.request, anchor);
  if (projectId === undefined) return;
  // Codex writes a thread's rollout once its first turn starts; the update fails until then.
  yield* input
    .request("thread/metadata/update", { threadId: input.nativeThreadId, projectId })
    .pipe(Effect.retry({ times: 5, schedule: Schedule.spaced("2 seconds") }));
});

/**
 * The Codex app files a thread under the project whose root is its folder, so T3 Code's worktree
 * and No project threads land outside every project. This assigns them to the project holding
 * their repository (or the scratch folder), if the user has one. It never creates projects: the
 * app only shows projects it created itself. Runs once per thread per app-server session, after
 * a turn starts. Best effort: Codex versions without projects skip it.
 */
export const codexProjectGrouper = (options: {
  readonly request: CodexRequest;
  readonly fileSystem: FileSystem.FileSystem;
  readonly baseDir: string;
  readonly scope: Scope.Scope;
}) => {
  const attempted = new Set<string>();
  return (nativeThreadId: string, cwd: string | null | undefined): Effect.Effect<void> => {
    if (cwd == null || attempted.has(nativeThreadId)) return Effect.void;
    attempted.add(nativeThreadId);
    return assignCodexProject({
      request: options.request,
      fileSystem: options.fileSystem,
      baseDir: options.baseDir,
      nativeThreadId,
      cwd,
    }).pipe(
      Effect.provide(NodePath.layer),
      Effect.timeout("30 seconds"),
      Effect.catchCause((cause) =>
        Effect.sync(() => attempted.delete(nativeThreadId)).pipe(
          Effect.andThen(
            Effect.logDebug("Codex project grouping skipped", { nativeThreadId, cause }),
          ),
        ),
      ),
      Effect.forkIn(options.scope),
      Effect.asVoid,
    );
  };
};
