import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as DesktopSecretVaultKey from "./DesktopSecretVaultKey.ts";

// A stand-in for the keychain: "encrypts" by prefixing, and can be told to refuse.
const fakeSafeStorage = (state: { available: boolean; backend?: string; refuse?: boolean }) =>
  Layer.mock(ElectronSafeStorage.ElectronSafeStorage)({
    isEncryptionAvailable: Effect.sync(() => state.available),
    selectedStorageBackend: Effect.sync(() => Option.fromUndefinedOr(state.backend)),
    encryptString: (value) => Effect.succeed(new TextEncoder().encode(`sealed:${value}`)),
    decryptString: (value) =>
      state.refuse
        ? Effect.fail(new ElectronSafeStorage.ElectronSafeStorageDecryptError({ cause: "denied" }))
        : Effect.succeed(new TextDecoder().decode(value).replace(/^sealed:/, "")),
  });

const readKey = (
  stateDir: string,
  state: { available: boolean; backend?: string; refuse?: boolean },
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    return yield* DesktopSecretVaultKey.readOrCreate.pipe(
      Effect.provide(
        Layer.mergeAll(
          fakeSafeStorage(state),
          // The key only needs where the desktop keeps its state.
          Layer.succeed(DesktopEnvironment.DesktopEnvironment, { path, stateDir } as never),
        ),
      ),
    );
  });

it.effect("keeps one key in the keychain, and never replaces one it cannot open", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "secret-vault-key-test-" });
    const state = { available: true, refuse: false };

    const first = yield* readKey(stateDir, state);
    assert.isTrue(Option.isSome(first));
    assert.match(Option.getOrThrow(first), /^[0-9a-f]{64}$/);
    const onDisk = yield* fs.readFileString(`${stateDir}/secret-vault-key`);
    assert.notInclude(onDisk, Option.getOrThrow(first));
    assert.deepEqual(yield* readKey(stateDir, state), first);

    state.refuse = true;
    assert.isTrue(Option.isNone(yield* readKey(stateDir, state)));
    assert.equal(yield* fs.readFileString(`${stateDir}/secret-vault-key`), onDisk);
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("gives no key where the keychain cannot protect one", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    for (const state of [{ available: false }, { available: true, backend: "basic_text" }]) {
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "secret-vault-key-test-" });
      assert.isTrue(Option.isNone(yield* readKey(stateDir, state)));
      assert.isFalse(yield* fs.exists(`${stateDir}/secret-vault-key`));
    }
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
