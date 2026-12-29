import { describe, expect, it } from "@effect/vitest";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";
import { vi } from "vite-plus/test";

vi.mock("expo-secure-store", () => ({
  deleteItemAsync: vi.fn(),
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
}));

vi.mock("../lib/runtime", async () => {
  const Layer = await import("effect/Layer");
  return {
    runtime: { runPromise: vi.fn() },
    layer: Layer.empty,
  };
});

import * as MobileDatabase from "../persistence/mobile-database";
import * as MobilePreferences from "../persistence/mobile-preferences";
import * as MobileSecureStorage from "../persistence/mobile-secure-storage";
import { createMobilePreferencesState } from "./preferences";
import { createThreadAutoTranslateState } from "./threadAutoTranslate";

function makeDeviceStorage() {
  let stored: MobileDatabase.StoredPreferencesJson | undefined;
  const secure = new Map<string, string>();
  const unused = () => Effect.die("unused");
  const database = MobileDatabase.MobileDatabase.of({
    loadCache: unused,
    listCache: unused,
    saveCache: unused,
    removeCache: unused,
    clearCacheKind: unused,
    clearEnvironmentCache: unused,
    clearAllCaches: Effect.die("unused"),
    inspectCaches: Effect.die("unused"),
    loadPreferencesJson: Effect.sync(() =>
      stored === undefined ? Option.none() : Option.some(stored),
    ),
    savePreferencesJson: (payload, updatedAt) =>
      Effect.sync(() => {
        stored = { payload, updatedAt };
      }),
  });
  const secureStorage = MobileSecureStorage.MobileSecureStorage.of({
    getItem: (key) => Effect.sync(() => secure.get(key) ?? null),
    setItem: (key, value) =>
      Effect.sync(() => {
        secure.set(key, value);
      }),
    removeItem: (key) =>
      Effect.sync(() => {
        secure.delete(key);
      }),
  });
  return MobilePreferences.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(MobileDatabase.MobileDatabase, database),
        Layer.succeed(MobileSecureStorage.MobileSecureStorage, secureStorage),
      ),
    ),
  );
}

/** Each launch of the app builds its preferences store again over the same device storage. */
const launch = (storage: ReturnType<typeof makeDeviceStorage>) =>
  Effect.gen(function* () {
    const preferences = createMobilePreferencesState(Atom.runtime(storage));
    const registry = AtomRegistry.make();
    const unmount = registry.mount(preferences.preferencesAtom);
    yield* AtomRegistry.getResult(registry, preferences.preferencesAtom, {
      suspendOnWaiting: true,
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        unmount();
        registry.dispose();
      }),
    );
    return { registry, autoTranslate: createThreadAutoTranslateState(preferences) };
  });

describe("thread auto-translate switch", () => {
  it.effect("keeps each thread's switch on the device across launches", () =>
    Effect.gen(function* () {
      const storage = makeDeviceStorage();
      const environmentId = EnvironmentId.make("environment-1");
      const first = scopeThreadRef(environmentId, ThreadId.make("thread-1"));
      const second = scopeThreadRef(environmentId, ThreadId.make("thread-2"));

      const before = yield* launch(storage);
      yield* Effect.promise(() => before.autoTranslate.toggle(before.registry, first));
      yield* Effect.promise(() => before.autoTranslate.toggle(before.registry, second));
      yield* Effect.promise(() => before.autoTranslate.toggle(before.registry, first));
      expect(before.registry.get(before.autoTranslate.enabledAtom(first))).toBe(false);
      expect(before.registry.get(before.autoTranslate.enabledAtom(second))).toBe(true);

      const after = yield* launch(storage);
      expect(after.registry.get(after.autoTranslate.enabledAtom(first))).toBe(false);
      expect(after.registry.get(after.autoTranslate.enabledAtom(second))).toBe(true);
    }).pipe(Effect.scoped),
  );
});
