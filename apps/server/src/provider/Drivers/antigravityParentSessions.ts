import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const READ_CONCURRENCY = 16;

/**
 * Child conversation to parent conversation. agy runs a subagent as a conversation of its own that
 * T3 never sees, and only the parent's `brain` folder names it. Unreadable folders name no children.
 */
export const readAntigravityParentSessions = Effect.fn("readAntigravityParentSessions")(function* (
  conversationDirs: readonly string[],
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const list = (dir: string) =>
    fileSystem.readDirectory(dir).pipe(Effect.orElseSucceed((): readonly string[] => []));

  const parents = new Map<string, string>();
  for (const dir of conversationDirs) {
    const brain = path.join(path.dirname(dir), "brain");
    yield* Effect.forEach(
      yield* list(brain),
      Effect.fnUntraced(function* (parent) {
        const children = yield* list(path.join(brain, parent, ".system_generated", "subagents"));
        for (const name of children) {
          if (name.endsWith(".json")) parents.set(name.slice(0, -".json".length), parent);
        }
      }),
      { concurrency: READ_CONCURRENCY, discard: true },
    );
  }
  return parents;
});
