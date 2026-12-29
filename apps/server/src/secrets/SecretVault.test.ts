import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { SecretVaultEntryId, type SecretVaultEntry } from "@t3tools/contracts/secretVault";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SecretVault from "./SecretVault.ts";

const KEY_A = "11".repeat(32);
const KEY_B = "22".repeat(32);

const memoryStore = (stored: Map<string, Uint8Array>) =>
  Layer.succeed(
    ServerSecretStore.ServerSecretStore,
    ServerSecretStore.ServerSecretStore.of({
      get: (name) => Effect.sync(() => Option.fromNullishOr(stored.get(name))),
      set: (name, value) => Effect.sync(() => void stored.set(name, value)),
      create: (name, value) => Effect.sync(() => void stored.set(name, value)),
      getOrCreateRandom: () => Effect.die("unused"),
      remove: (name) => Effect.sync(() => void stored.delete(name)),
    }),
  );

const withVault = <A, E>(
  stored: Map<string, Uint8Array>,
  key: string | undefined,
  body: (vault: SecretVault.SecretVault["Service"]) => Effect.Effect<A, E>,
) =>
  SecretVault.SecretVault.pipe(
    Effect.flatMap(body),
    Effect.provide(
      SecretVault.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            memoryStore(stored),
            NodeCrypto.layer,
            // The vault reads only the key from the server's config.
            Layer.succeed(
              ServerConfig.ServerConfig,
              (key === undefined ? {} : { secretVaultKey: Redacted.make(key) }) as never,
            ),
          ),
        ),
      ),
    ),
  );

const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

it.effect("keys come from the tags unless the user gives one, and never repeat", () =>
  withVault(new Map(), KEY_A, (vault) =>
    Effect.gen(function* () {
      yield* vault.save({ value: "cf-1", tags: ["cloudflare", "api-token"] });
      yield* vault.save({ value: "cf-2", tags: ["Cloudflare", "API token"] });
      yield* vault.save({ value: "pin", tags: [] });
      const custom = yield* vault.save({ value: "ghp", key: "GH_TOKEN", tags: ["github"] });
      assert.isTrue(custom.customKey);
      const { entries, storage } = yield* vault.list;
      assert.equal(storage, "keychain");
      assert.deepEqual(
        entries.map((entry) => [entry.key, entry.tags]),
        [
          ["CLOUDFLARE_API_TOKEN", ["cloudflare", "api-token"]],
          ["CLOUDFLARE_API_TOKEN_2", ["cloudflare", "api-token"]],
          ["SECRET_1", []],
          ["GH_TOKEN", ["github"]],
        ],
      );
      const taken = yield* vault
        .save({ value: "x", key: "cloudflare_api_token", tags: [] })
        .pipe(Effect.flip);
      assert.equal(taken.reason, "key_taken");
      assert.equal(yield* vault.previewKey(["cloudflare", "api-token"]), "CLOUDFLARE_API_TOKEN_3");
      // Editing keeps the value when none is sent, and the entry keeps its own key.
      const edited = yield* vault.save({
        id: custom.id,
        key: "GH_TOKEN",
        tags: ["github", "work"],
      });
      assert.deepEqual(edited.tags, ["github", "work"]);
      assert.deepEqual(yield* vault.readByKey("gh_token"), Option.some("ghp"));
      const missing = yield* vault.save({ tags: ["new"] }).pipe(Effect.flip);
      assert.equal(missing.reason, "value_required");
      yield* vault.remove({ id: custom.id });
      assert.isTrue(Option.isNone(yield* vault.readByKey("GH_TOKEN")));
    }),
  ),
);

it.effect("only opted-in saved secrets are available to new agent processes", () =>
  withVault(new Map(), KEY_A, (vault) =>
    Effect.gen(function* () {
      const saved = yield* vault.save({ value: "dummy-v1", tags: ["github", "token"] });
      yield* vault.save({ value: "dummy-password", tags: ["sudo"] });
      assert.isFalse(saved.injectOnStart);
      assert.deepEqual(yield* vault.agentEnvironment, {});
      const enabled = yield* vault.save({
        id: saved.id,
        tags: saved.tags,
        injectOnStart: true,
      });
      assert.isTrue(enabled.injectOnStart);
      assert.notInclude(JSON.stringify(yield* vault.list), "dummy-v1");
      assert.deepEqual(yield* vault.agentEnvironment, { GITHUB_TOKEN: "dummy-v1" });
      // Older clients omitting the flag leave the opt-in unchanged.
      yield* vault.save({ id: saved.id, tags: saved.tags, value: "dummy-v2" });
      assert.deepEqual(yield* vault.agentEnvironment, { GITHUB_TOKEN: "dummy-v2" });
      assert.equal(
        (yield* vault
          .save({ id: saved.id, tags: saved.tags, key: "github.token", injectOnStart: true })
          .pipe(Effect.flip)).reason,
        "invalid_environment_key",
      );
      assert.equal(
        (yield* vault
          .save({ id: saved.id, tags: saved.tags, value: "bad\0value", injectOnStart: true })
          .pipe(Effect.flip)).reason,
        "invalid_environment_value",
      );
      yield* vault.save({ id: saved.id, tags: saved.tags, injectOnStart: false });
      assert.deepEqual(yield* vault.agentEnvironment, {});
      yield* vault.save({ id: saved.id, tags: saved.tags, injectOnStart: true });
      yield* vault.remove({ id: saved.id });
      assert.deepEqual(yield* vault.agentEnvironment, {});
    }),
  ),
);

it.effect("vault entries written before auto-injection remain opted out", () =>
  withVault(
    new Map([
      [
        "secret-vault",
        new TextEncoder().encode(
          "T3V0" +
            JSON.stringify({
              entries: [
                {
                  id: "legacy",
                  key: "LEGACY_TOKEN",
                  tags: [],
                  value: "dummy",
                  createdAt: "2026-11-01T00:00:00Z",
                  updatedAt: "2026-11-01T00:00:00Z",
                },
              ],
            }),
        ),
      ],
    ]),
    undefined,
    (vault) =>
      Effect.gen(function* () {
        assert.isFalse((yield* vault.list).entries[0]?.injectOnStart);
        assert.deepEqual(yield* vault.agentEnvironment, {});
      }),
  ),
);

it.effect("values are sealed with the desktop's key, and stay locked without it", () =>
  Effect.gen(function* () {
    const stored = new Map<string, Uint8Array>();
    yield* withVault(stored, KEY_A, (vault) =>
      vault.save({ value: "cf-fixture-token", tags: ["cloudflare"] }),
    );
    const sealed = stored.get("secret-vault");
    assert.isTrue(text(sealed).startsWith("T3V1"));
    assert.notInclude(text(sealed), "cf-fixture-token");
    assert.notInclude(text(sealed), "cloudflare");

    for (const key of [undefined, KEY_B]) {
      yield* withVault(stored, key, (vault) =>
        Effect.gen(function* () {
          assert.equal((yield* vault.list.pipe(Effect.flip)).reason, "locked");
          assert.equal((yield* vault.search("cloudflare").pipe(Effect.flip)).reason, "locked");
          const refused = yield* vault.save({ value: "x", tags: [] }).pipe(Effect.flip);
          assert.equal(refused.reason, "locked");
        }),
      );
      assert.strictEqual(stored.get("secret-vault"), sealed);
    }

    const found = yield* withVault(stored, KEY_A, (vault) => vault.search("cloudflare"));
    assert.deepEqual(
      found.map((match) => match.value),
      ["cf-fixture-token"],
    );
  }),
);

it.effect("a vault saved without a key is sealed once the desktop sends one", () =>
  Effect.gen(function* () {
    const stored = new Map<string, Uint8Array>();
    const storage = yield* withVault(stored, undefined, (vault) =>
      vault.save({ value: "pin-1", tags: ["pixel"] }).pipe(
        Effect.andThen(vault.list),
        Effect.map((list) => list.storage),
      ),
    );
    assert.equal(storage, "file");
    assert.isTrue(text(stored.get("secret-vault")).startsWith("T3V0"));
    yield* withVault(stored, KEY_A, (vault) =>
      Effect.gen(function* () {
        assert.lengthOf((yield* vault.list).entries, 1);
        yield* vault.save({ value: "pin-2", tags: ["pixel", "work"] });
      }),
    );
    assert.isTrue(text(stored.get("secret-vault")).startsWith("T3V1"));
    assert.notInclude(text(stored.get("secret-vault")), "pin-1");
  }),
);

const entry = (key: string, tags: ReadonlyArray<string>, updatedAt = "2026-11-01T00:00:00Z") =>
  ({
    id: SecretVaultEntryId.make(`sv_${key.toLowerCase()}`),
    key,
    customKey: false,
    tags,
    createdAt: updatedAt,
    updatedAt,
  }) satisfies SecretVaultEntry;

it("search matches the words that name a secret, not the kind of secret", () => {
  const entries = [
    entry("CLOUDFLARE_API_TOKEN", ["cloudflare", "api-token"]),
    entry("GITHUB_PERSONAL", ["github", "personal"], "2026-11-02T00:00:00Z"),
    entry("GITHUB_WORK", ["github", "work"], "2026-11-03T00:00:00Z"),
    entry("OPENAI_API_KEY", ["openai", "api-key"]),
    entry("PROD_DB", ["数据库", "生产"]),
  ];
  const keys = (query: string) =>
    SecretVault.rankSecretVaultEntries(entries, query).map((match) => match.key);
  assert.deepEqual(keys("cloudflare api token"), ["CLOUDFLARE_API_TOKEN"]);
  // Both GitHub entries match; "token" alone must not pull in OpenAI's.
  assert.deepEqual(keys("github token"), ["GITHUB_WORK", "GITHUB_PERSONAL"]);
  assert.deepEqual(keys("the work GitHub PAT"), ["GITHUB_WORK"]);
  assert.deepEqual(keys("OPENAI_API_KEY"), ["OPENAI_API_KEY"]);
  assert.deepEqual(keys("api key"), ["OPENAI_API_KEY"]);
  assert.deepEqual(keys("生产数据库密码"), ["PROD_DB"]);
  assert.deepEqual(keys("stripe secret key"), []);
  assert.deepEqual(keys("cloud"), ["CLOUDFLARE_API_TOKEN"]);
});

it("a variable name finds only that secret, so a missing one is asked for", () => {
  const entries = [
    entry("TRACE_APP_SECRET", ["trace", "tianjige", "天机阁", "bk-app-secret"]),
    entry("GITHUB_WORK", ["github", "work"], "2026-11-03T00:00:00Z"),
    entry("GITHUB_PERSONAL", ["github", "personal"], "2026-11-02T00:00:00Z"),
  ];
  const keys = (query: string) =>
    SecretVault.rankSecretVaultEntries(entries, query).map((match) => match.key);
  assert.deepEqual(keys("TRACE_APP_CODE"), []);
  assert.deepEqual(keys("天机阁 TRACE_APP_CODE"), []);
  assert.deepEqual(keys("TRACE_APP_SECRET"), ["TRACE_APP_SECRET"]);
  assert.deepEqual(keys("TRACE_APP"), ["TRACE_APP_SECRET"]);
  assert.deepEqual(keys("天机阁"), ["TRACE_APP_SECRET"]);
  assert.deepEqual(keys("GITHUB_TOKEN for work"), ["GITHUB_WORK", "GITHUB_PERSONAL"]);
});

it("a searched-for secret starts with the query's words as tags", () => {
  assert.deepEqual(SecretVault.suggestSecretTags("the Staging QA password for acme"), [
    "staging",
    "qa",
    "password",
    "acme",
  ]);
  assert.deepEqual(SecretVault.suggestSecretTags("Cloudflare API token"), [
    "cloudflare",
    "api",
    "token",
  ]);
});
