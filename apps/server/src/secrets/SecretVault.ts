// Secrets the user saves for agents. One document holds every entry, values included, so a save
// is one atomic write. The desktop app passes a key it keeps in the OS keychain to seal it; a
// server started without one stores it in the owner-only secret store as is.
import {
  assignSecretVaultKeys,
  isSecretVaultEnvironmentKey,
  normalizeSecretVaultTag,
  SecretVaultEntryId,
  SecretVaultError,
  type SecretVaultEntry,
  type SecretVaultListResult,
  type SecretVaultRemoveInput,
  type SecretVaultSaveInput,
  type SecretVaultStorage,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Aead from "effect/crypto/Aead";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";

const VAULT_SECRET_NAME = "secret-vault";
const SEALED_MAGIC = new TextEncoder().encode("T3V1");
const PLAIN_MAGIC = new TextEncoder().encode("T3V0");
const SEAL_AAD = new TextEncoder().encode("t3-secret-vault");
const NONCE_BYTES = 24;
const SECRET_SEARCH_LIMIT = 5;

const StoredEntry = Schema.Struct({
  id: Schema.String,
  key: Schema.optional(Schema.String),
  tags: Schema.Array(Schema.String),
  injectOnStart: Schema.optionalKey(Schema.Boolean),
  value: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
type StoredEntry = typeof StoredEntry.Type;
const StoredVault = Schema.fromJsonString(Schema.Struct({ entries: Schema.Array(StoredEntry) }));
const decodeStoredVault = Schema.decodeUnknownEffect(StoredVault);
const encodeStoredVault = Schema.encodeEffect(StoredVault);

export interface SecretVaultMatch {
  readonly entry: SecretVaultEntry;
  readonly value: string;
}

export class SecretVault extends Context.Service<
  SecretVault,
  {
    readonly list: Effect.Effect<SecretVaultListResult, SecretVaultError>;
    readonly save: (
      input: SecretVaultSaveInput,
    ) => Effect.Effect<SecretVaultEntry, SecretVaultError>;
    readonly remove: (input: SecretVaultRemoveInput) => Effect.Effect<void, SecretVaultError>;
    /** The best matches for what an agent asked for, values included. */
    readonly search: (
      query: string,
    ) => Effect.Effect<ReadonlyArray<SecretVaultMatch>, SecretVaultError>;
    readonly agentEnvironment: Effect.Effect<NodeJS.ProcessEnv, SecretVaultError>;
    readonly readByKey: (key: string) => Effect.Effect<Option.Option<string>, SecretVaultError>;
    /** The key a secret with these tags and no custom key would get if saved now. */
    readonly previewKey: (tags: ReadonlyArray<string>) => Effect.Effect<string, SecretVaultError>;
  }
>()("t3/secrets/SecretVault") {}

const startsWith = (bytes: Uint8Array, prefix: Uint8Array) =>
  bytes.byteLength >= prefix.byteLength && prefix.every((byte, index) => bytes[index] === byte);

const concat = (...parts: ReadonlyArray<Uint8Array>) => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
};

export const normalizeTags = (tags: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...new Set(tags.map(normalizeSecretVaultTag).filter((tag) => tag !== "")),
];

const toEntries = (stored: ReadonlyArray<StoredEntry>): ReadonlyArray<SecretVaultEntry> => {
  const keys = assignSecretVaultKeys(stored);
  return stored.map((entry, index) => ({
    id: SecretVaultEntryId.make(entry.id),
    key: keys[index]!,
    customKey: entry.key !== undefined,
    tags: entry.tags,
    injectOnStart: entry.injectOnStart ?? false,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  }));
};

// Words that say what kind of secret it is, not whose: alone they would match every entry.
const GENERIC_WORDS = new Set([
  "a",
  "access",
  "an",
  "api",
  "auth",
  "cred",
  "credential",
  "credentials",
  "creds",
  "for",
  "key",
  "keys",
  "login",
  "my",
  "of",
  "pass",
  "passwd",
  "password",
  "pat",
  "secret",
  "secrets",
  "the",
  "to",
  "token",
  "tokens",
  "value",
]);
const HAN = /\p{Script=Han}/u;

const termsOf = (entry: SecretVaultEntry) => {
  const terms = new Set<string>();
  for (const word of [...entry.tags, entry.key.toLowerCase()]) {
    terms.add(word);
    for (const part of word.split(/[-_.]+/u)) if (part !== "") terms.add(part);
  }
  return [...terms];
};

const matchesTerm = (token: string, terms: ReadonlyArray<string>) =>
  terms.some(
    (term) =>
      term === token ||
      (token.length >= 3 && term.startsWith(token)) ||
      (term.length >= 3 && token.startsWith(term)) ||
      (HAN.test(token) && (term.includes(token) || token.includes(term))),
  );

const specificParts = (parts: ReadonlyArray<string>) => {
  const specific = parts.filter((part) => !GENERIC_WORDS.has(part));
  return specific.length > 0 ? specific : parts;
};

/**
 * Entries that match the most words that name the secret (not "api" or "token"), best first.
 * A query of only such words matches on them instead. A variable name such as TRACE_APP_CODE
 * asks for one secret, so only its words count and all of them must match: a near miss like
 * TRACE_APP_SECRET would block asking the user for the missing one.
 */
export function rankSecretVaultEntries(
  entries: ReadonlyArray<SecretVaultEntry>,
  query: string,
): ReadonlyArray<SecretVaultEntry> {
  const words = [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}_]+/u))]
    .map((word) => word.split("_").filter((part) => part !== ""))
    .filter((parts) => parts.length > 0);
  const tokens = [...new Set(words.flat())];
  const names = words.filter((parts) => parts.length > 1);
  const required =
    names.length > 0 ? names.map(specificParts) : specificParts(tokens).map((token) => [token]);
  const scored = entries.flatMap((entry) => {
    const terms = termsOf(entry);
    const matched = required.filter((parts) =>
      parts.every((token) => matchesTerm(token, terms)),
    ).length;
    if (matched === 0) return [];
    const bonus = tokens.filter((token) => terms.includes(token)).length;
    return [{ entry, matched, bonus }];
  });
  const best = Math.max(0, ...scored.map((candidate) => candidate.matched));
  return scored
    .filter((candidate) => candidate.matched === best)
    .toSorted(
      (left, right) =>
        right.bonus - left.bonus || right.entry.updatedAt.localeCompare(left.entry.updatedAt),
    )
    .slice(0, SECRET_SEARCH_LIMIT)
    .map((candidate) => candidate.entry);
}

const FILLER_WORDS = new Set([
  "a",
  "an",
  "and",
  "for",
  "in",
  "my",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

/** Starting tags for a secret an agent searched for: the query's words, as the user may keep them. */
export const suggestSecretTags = (query: string): ReadonlyArray<string> =>
  normalizeTags(
    query
      .toLowerCase()
      .split(/[^\p{L}\p{N}-]+/u)
      .filter((word) => word !== "" && !FILLER_WORDS.has(word)),
  ).slice(0, 4);

const make = Effect.gen(function* () {
  const store = yield* ServerSecretStore.ServerSecretStore;
  const config = yield* ServerConfig.ServerConfig;
  const aead = yield* Aead.Aead;
  const random = yield* SecureRandom.SecureRandom;

  const sealKey =
    config.secretVaultKey === undefined
      ? Option.none<Aead.Key<typeof Aead.xchacha20Poly1305>>()
      : yield* Result.match(Hex.decode(Redacted.value(config.secretVaultKey)), {
          onFailure: () => Effect.succeed(Option.none<Aead.Key<typeof Aead.xchacha20Poly1305>>()),
          onSuccess: (bytes) =>
            Aead.key(Aead.xchacha20Poly1305, bytes).pipe(
              Effect.asSome,
              Effect.orElseSucceed(() => Option.none()),
            ),
        });
  if (config.secretVaultKey !== undefined && Option.isNone(sealKey)) {
    yield* Effect.logWarning("Ignored a malformed saved-secrets key from the desktop app.");
  }
  const storage: SecretVaultStorage = Option.isSome(sealKey) ? "keychain" : "file";
  const fail = (reason: SecretVaultError["reason"]) => (cause: unknown) =>
    new SecretVaultError({ reason, cause });

  const readStored = Effect.gen(function* () {
    const bytes = yield* store.get(VAULT_SECRET_NAME).pipe(Effect.mapError(fail("read_failed")));
    if (Option.isNone(bytes)) return [] as ReadonlyArray<StoredEntry>;
    const raw = bytes.value;
    let json: Uint8Array;
    if (startsWith(raw, SEALED_MAGIC)) {
      // Never fall back to an empty vault: a save would then replace what this server cannot read.
      if (Option.isNone(sealKey)) return yield* new SecretVaultError({ reason: "locked" });
      const nonce = raw.subarray(SEALED_MAGIC.byteLength, SEALED_MAGIC.byteLength + NONCE_BYTES);
      json = yield* aead
        .decrypt(sealKey.value, raw.subarray(SEALED_MAGIC.byteLength + NONCE_BYTES), {
          nonce,
          aad: SEAL_AAD,
        })
        .pipe(Effect.mapError(fail("locked")));
    } else if (startsWith(raw, PLAIN_MAGIC)) {
      json = raw.subarray(PLAIN_MAGIC.byteLength);
    } else {
      return yield* new SecretVaultError({ reason: "read_failed" });
    }
    const vault = yield* decodeStoredVault(new TextDecoder().decode(json)).pipe(
      Effect.mapError(fail("read_failed")),
    );
    return vault.entries;
  });

  // A vault saved before the desktop app sent a key is sealed on its next write.
  const writeStored = Effect.fn("SecretVault.writeStored")(
    function* (entries: ReadonlyArray<StoredEntry>) {
      const json = new TextEncoder().encode(yield* encodeStoredVault({ entries }));
      if (Option.isNone(sealKey)) {
        yield* store.set(VAULT_SECRET_NAME, concat(PLAIN_MAGIC, json));
        return;
      }
      const nonce = yield* random.randomBytes(NONCE_BYTES);
      const sealed = yield* aead.encrypt(sealKey.value, json, { nonce, aad: SEAL_AAD });
      yield* store.set(VAULT_SECRET_NAME, concat(SEALED_MAGIC, nonce, sealed));
    },
    Effect.mapError(fail("store_failed")),
  );

  const writeLock = yield* Semaphore.make(1);

  const list: SecretVault["Service"]["list"] = readStored.pipe(
    Effect.map((stored) => ({ entries: toEntries(stored), storage })),
    Effect.withSpan("SecretVault.list"),
  );

  const save: SecretVault["Service"]["save"] = Effect.fn("SecretVault.save")(function* (input) {
    const stored = yield* readStored;
    const now = DateTime.formatIso(yield* DateTime.now);
    const tags = normalizeTags(input.tags);
    const key = input.key ?? undefined;
    const index = input.id === undefined ? -1 : stored.findIndex((entry) => entry.id === input.id);
    if (input.id !== undefined && index === -1) {
      return yield* new SecretVaultError({ reason: "not_found" });
    }
    const previous = index === -1 ? undefined : stored[index]!;
    const value = input.value ?? previous?.value;
    if (value === undefined) return yield* new SecretVaultError({ reason: "value_required" });
    if (key !== undefined) {
      const others = toEntries(stored).filter((entry) => entry.id !== input.id);
      if (others.some((entry) => entry.key.toUpperCase() === key.toUpperCase())) {
        return yield* new SecretVaultError({ reason: "key_taken" });
      }
    }
    const id =
      previous?.id ??
      `sv_${Hex.encode(yield* random.randomBytes(8).pipe(Effect.mapError(fail("store_failed"))))}`;
    const entry: StoredEntry = {
      id,
      ...(key === undefined ? {} : { key }),
      tags,
      injectOnStart: input.injectOnStart ?? previous?.injectOnStart ?? false,
      value,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    };
    const next =
      index === -1 ? [...stored, entry] : stored.map((old, at) => (at === index ? entry : old));
    const metadata = toEntries(next).find((candidate) => candidate.id === id)!;
    if (metadata.injectOnStart && !isSecretVaultEnvironmentKey(metadata.key)) {
      return yield* new SecretVaultError({ reason: "invalid_environment_key" });
    }
    if (metadata.injectOnStart && value.includes("\0")) {
      return yield* new SecretVaultError({ reason: "invalid_environment_value" });
    }
    yield* writeStored(next);
    return metadata;
  }, writeLock.withPermits(1));

  const remove: SecretVault["Service"]["remove"] = Effect.fn("SecretVault.remove")(function* (
    input,
  ) {
    const stored = yield* readStored;
    if (!stored.some((entry) => entry.id === input.id)) return;
    yield* writeStored(stored.filter((entry) => entry.id !== input.id));
  }, writeLock.withPermits(1));

  const search: SecretVault["Service"]["search"] = Effect.fn("SecretVault.search")(
    function* (query) {
      const stored = yield* readStored;
      const values = new Map(stored.map((entry) => [entry.id, entry.value]));
      const matches = rankSecretVaultEntries(toEntries(stored), query);
      yield* Effect.annotateCurrentSpan({ "secret_vault.matches": matches.length });
      return matches.map((entry) => ({ entry, value: values.get(entry.id)! }));
    },
  );

  const agentEnvironment = readStored.pipe(
    Effect.map((stored) =>
      Object.fromEntries(
        toEntries(stored).flatMap((entry, index) =>
          entry.injectOnStart &&
          isSecretVaultEnvironmentKey(entry.key) &&
          !stored[index]!.value.includes("\0")
            ? [[entry.key, stored[index]!.value]]
            : [],
        ),
      ),
    ),
    Effect.withSpan("SecretVault.agentEnvironment"),
  );

  const readByKey: SecretVault["Service"]["readByKey"] = Effect.fn("SecretVault.readByKey")(
    function* (key) {
      const stored = yield* readStored;
      const entry = toEntries(stored).find(
        (candidate) => candidate.key.toUpperCase() === key.toUpperCase(),
      );
      return Option.fromUndefinedOr(
        entry === undefined ? undefined : stored.find((candidate) => candidate.id === entry.id),
      ).pipe(Option.map((candidate) => candidate.value));
    },
  );

  const previewKey: SecretVault["Service"]["previewKey"] = (tags) =>
    readStored.pipe(
      Effect.map((stored) =>
        assignSecretVaultKeys([...stored, { tags: normalizeTags(tags) }]).at(-1)!,
      ),
    );

  return SecretVault.of({ list, save, remove, search, agentEnvironment, readByKey, previewKey });
});

export const layer = Layer.effect(SecretVault, make);
