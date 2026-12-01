import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";

const KEY_FILE_NAME = "secret-vault-key";
const KEY_PATTERN = /^[0-9a-f]{64}$/;

/**
 * The key the backend seals saved secrets with, kept encrypted by the OS keychain (safeStorage).
 * None when the keychain cannot protect it, so the backend stores them as an owner-only file.
 */
export const readOrCreate = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const random = yield* SecureRandom.SecureRandom;
  const keyPath = environment.path.join(environment.stateDir, KEY_FILE_NAME);

  const available = yield* safeStorage.isEncryptionAvailable.pipe(
    Effect.orElseSucceed(() => false),
  );
  // Linux without a keyring falls back to a fixed password, which protects nothing.
  const backend = yield* safeStorage.selectedStorageBackend;
  if (!available || Option.contains(backend, "basic_text")) return Option.none<string>();

  // A key this build cannot open stays as it is: a new one would lock the vault sealed with it.
  const open = (stored: string) => {
    const encrypted = Base64.decode(stored.trim());
    if (Result.isFailure(encrypted)) return Effect.succeed(Option.none<string>());
    return safeStorage.decryptString(encrypted.success).pipe(
      Effect.map((key) => (KEY_PATTERN.test(key) ? Option.some(key) : Option.none<string>())),
      Effect.catch((cause) =>
        Effect.logWarning("Could not open the saved-secrets key from the keychain.", {
          cause,
        }).pipe(Effect.as(Option.none<string>())),
      ),
    );
  };

  const stored = yield* fileSystem.readFileString(keyPath).pipe(Effect.option);
  if (Option.isSome(stored)) return yield* open(stored.value);

  const key = Hex.encode(yield* random.randomBytes(32).pipe(Effect.orDie));
  const encrypted = yield* safeStorage.encryptString(key).pipe(Effect.option);
  if (Option.isNone(encrypted)) return Option.none<string>();
  const written = yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true }).pipe(
    Effect.andThen(
      fileSystem.writeFileString(keyPath, Base64.encode(encrypted.value), {
        flag: "wx",
        mode: 0o600,
      }),
    ),
    Effect.as(true),
    Effect.catch((cause) =>
      Effect.logWarning("Could not persist the saved-secrets key.", { cause }).pipe(
        Effect.as(false),
      ),
    ),
  );
  if (written) return Option.some(key);
  // Another start may have written its key first; use whichever is on disk.
  const raced = yield* fileSystem.readFileString(keyPath).pipe(Effect.option);
  return Option.isSome(raced) ? yield* open(raced.value) : Option.none<string>();
});
