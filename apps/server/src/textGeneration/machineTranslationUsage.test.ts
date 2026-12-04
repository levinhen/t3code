import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";

import { makeUsageLedger } from "./machineTranslationUsage.ts";

const GOOGLE = {
  apiKey: "google-key",
  keyId: undefined,
  region: undefined,
  label: "Google Translate",
};

it.effect("stops an account at its monthly limit, across restarts, until its next month", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const file = `${yield* fileSystem.makeTempDirectoryScoped()}/usage.json`;
    yield* TestClock.setTime(Date.UTC(2026, 11, 15));
    const ledger = yield* makeUsageLedger(file);

    yield* ledger.reserve("google", GOOGLE, 449_990);
    const refused = yield* ledger.reserve("google", GOOGLE, 11).pipe(Effect.flip);
    assert.strictEqual(
      refused.detail,
      "Google Translate has 10 of its 450,000 free characters left this month; this needs 11.",
    );
    yield* ledger.reserve("google", { ...GOOGLE, apiKey: "another-google-key" }, 11);

    const restarted = yield* makeUsageLedger(file);
    yield* restarted.reserve("google", GOOGLE, 10);
    assert.deepStrictEqual(yield* restarted.usage("google", GOOGLE), {
      used: 450_000,
      limit: 450_000,
    });

    // Google bills by Pacific time, so its month turns at 08:00 UTC.
    yield* TestClock.setTime(Date.UTC(2027, 0, 1, 7, 59));
    assert.strictEqual((yield* restarted.usage("google", GOOGLE)).used, 450_000);
    yield* TestClock.setTime(Date.UTC(2027, 0, 1, 8, 0));
    assert.strictEqual((yield* restarted.usage("google", GOOGLE)).used, 0);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("never sends with a DeepL API Pro key, which has no free allowance", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const ledger = yield* makeUsageLedger(
      `${yield* fileSystem.makeTempDirectoryScoped()}/usage.json`,
    );
    const account = { ...GOOGLE, apiKey: "deepl-pro-key", label: "DeepL" };
    const refused = yield* ledger.check("deepl", account, 1).pipe(Effect.flip);
    assert.include(refused.detail, "paid DeepL API Pro key");
    yield* ledger.check("deepl", { ...account, apiKey: "deepl-free-key:fx" }, 1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("sends nothing when it can't read what it already used", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const file = `${yield* fileSystem.makeTempDirectoryScoped()}/usage.json`;
    yield* fileSystem.writeFileString(file, "{ not json");
    const ledger = yield* makeUsageLedger(file);
    const refused = yield* ledger.reserve("google", GOOGLE, 1).pipe(Effect.flip);
    assert.include(refused.detail, "couldn't read how much machine translation it used");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
