import * as NodeCrypto from "node:crypto";

import { TurnTranslationResult } from "@t3tools/contracts/turnTranslation";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

// A translation is kept this long after it was written; showing the text later translates it again.
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const decodeEntry = Schema.decodeUnknownEffect(Schema.fromJsonString(TurnTranslationResult));

/**
 * Finished translations, one file each, so a reload, a restart, or a second device showing the same
 * text spends nothing. A missing or unreadable file is a miss.
 */
export const makeTranslationCache = Effect.fn("TranslationCache.make")(function* (
  directory: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const fileFor = (key: ReadonlyArray<unknown>) =>
    path.join(
      directory,
      `${NodeCrypto.createHash("sha256").update(JSON.stringify(key)).digest("hex")}.json`,
    );

  const read = (key: ReadonlyArray<unknown>) =>
    fileSystem.readFileString(fileFor(key)).pipe(Effect.flatMap(decodeEntry), Effect.option);

  const write = (key: ReadonlyArray<unknown>, result: TurnTranslationResult) =>
    fileSystem
      .makeDirectory(directory, { recursive: true })
      .pipe(
        Effect.andThen(fileSystem.writeFileString(fileFor(key), JSON.stringify(result))),
        Effect.ignore({ log: true }),
      );

  const prune = Effect.gen(function* () {
    const cutoff = (yield* Clock.currentTimeMillis) - MAX_AGE_MS;
    const names = yield* fileSystem.readDirectory(directory);
    yield* Effect.forEach(
      names,
      (name) => {
        const file = path.join(directory, name);
        return fileSystem.stat(file).pipe(
          Effect.flatMap((info) =>
            Option.exists(info.mtime, (mtime) => mtime.getTime() < cutoff)
              ? fileSystem.remove(file)
              : Effect.void,
          ),
          Effect.ignore,
        );
      },
      { discard: true },
    );
  }).pipe(Effect.ignore);

  return { read, write, prune };
});
