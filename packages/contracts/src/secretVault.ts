import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const SECRET_VAULT_MAX_TAGS = 12;

/** Lowercase, no spaces or commas, so a tag reads the same in a list, a search and a key. */
export const SecretVaultTag = TrimmedNonEmptyString.check(
  Schema.isMaxLength(32),
  Schema.isPattern(/^[^\s,A-Z]+$/u),
);
export type SecretVaultTag = typeof SecretVaultTag.Type;

/** What an agent calls a saved secret, such as `CLOUDFLARE_API_TOKEN`. Unique per server. */
export const SecretVaultKey = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_.-]*$/),
);
export type SecretVaultKey = typeof SecretVaultKey.Type;

export const SecretVaultEntryId = TrimmedNonEmptyString.pipe(Schema.brand("SecretVaultEntryId"));
export type SecretVaultEntryId = typeof SecretVaultEntryId.Type;

/** A saved secret as clients see it; the value never leaves the server. */
export const SecretVaultEntry = Schema.Struct({
  id: SecretVaultEntryId,
  key: SecretVaultKey,
  /** False when the key was made from the tags because the user gave none. */
  customKey: Schema.Boolean,
  tags: Schema.Array(SecretVaultTag),
  injectOnStart: Schema.optionalKey(Schema.Boolean),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SecretVaultEntry = typeof SecretVaultEntry.Type;

/** `keychain`: sealed with a key the desktop app keeps in the OS keychain. `file`: owner-only file. */
export const SecretVaultStorage = Schema.Literals(["keychain", "file"]);
export type SecretVaultStorage = typeof SecretVaultStorage.Type;

export const SecretVaultListResult = Schema.Struct({
  entries: Schema.Array(SecretVaultEntry),
  storage: SecretVaultStorage,
});
export type SecretVaultListResult = typeof SecretVaultListResult.Type;

const SecretVaultTags = Schema.Array(SecretVaultTag).check(
  Schema.isMaxLength(SECRET_VAULT_MAX_TAGS),
);

/** Adds a secret, or with `id` edits one; a missing `value` keeps the stored one. */
export const SecretVaultSaveInput = Schema.Struct({
  id: Schema.optional(SecretVaultEntryId),
  value: Schema.optional(TrimmedNonEmptyString),
  /** `null` or absent: the key is made from the tags. */
  key: Schema.optional(Schema.NullOr(SecretVaultKey)),
  tags: SecretVaultTags,
  injectOnStart: Schema.optionalKey(Schema.Boolean),
});
export type SecretVaultSaveInput = typeof SecretVaultSaveInput.Type;

export const SecretVaultRemoveInput = Schema.Struct({ id: SecretVaultEntryId });
export type SecretVaultRemoveInput = typeof SecretVaultRemoveInput.Type;

const SECRET_VAULT_FAILURE_MESSAGES = {
  locked:
    "Saved secrets are locked: they were sealed with a keychain key this server was not given. Open the T3 Code desktop app that saved them.",
  not_found: "That saved secret no longer exists.",
  key_taken: "Another saved secret already uses that key.",
  value_required: "Enter the secret's value.",
  invalid_environment_key: "Use a valid environment variable name to inject this secret.",
  invalid_environment_value: "An environment variable cannot contain a null character.",
  store_failed: "Could not save the secret.",
  read_failed: "Could not read saved secrets.",
} as const;

export const SecretVaultFailureReason = Schema.Literals(
  Object.keys(SECRET_VAULT_FAILURE_MESSAGES) as Array<keyof typeof SECRET_VAULT_FAILURE_MESSAGES>,
);
export type SecretVaultFailureReason = typeof SecretVaultFailureReason.Type;

export class SecretVaultError extends Schema.TaggedError<SecretVaultError>()("SecretVaultError", {
  reason: SecretVaultFailureReason,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return SECRET_VAULT_FAILURE_MESSAGES[this.reason];
  }
}

/** A tag as typed, made to fit `SecretVaultTag`: lowercase, words joined by `-`. */
export function normalizeSecretVaultTag(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s,]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 32);
}

const KEY_STOP_CHARACTERS = /[^A-Za-z0-9]+/g;

/** The key a secret gets from its tags when the user gave none, before making it unique. */
export function secretVaultKeyFromTags(tags: ReadonlyArray<string>): string {
  const base = tags
    .map((tag) => tag.replace(KEY_STOP_CHARACTERS, "_"))
    .join("_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .toUpperCase()
    .slice(0, 48)
    .replace(/_$/, "");
  if (base === "") return "SECRET";
  return /^[0-9]/.test(base) ? `SECRET_${base}` : base;
}

/**
 * Keys for entries in order: a custom key as given, otherwise one made from the tags, with `_2`,
 * `_3`… after a key already taken. An entry with neither tags nor a key is `SECRET_1`, `SECRET_2`….
 */
export function assignSecretVaultKeys(
  entries: ReadonlyArray<{
    readonly key?: string | undefined;
    readonly tags: ReadonlyArray<string>;
  }>,
): ReadonlyArray<string> {
  const taken = new Set(
    entries.flatMap((entry) => (entry.key === undefined ? [] : [entry.key.toUpperCase()])),
  );
  return entries.map((entry) => {
    if (entry.key !== undefined) return entry.key;
    const base = secretVaultKeyFromTags(entry.tags);
    let candidate = base === "SECRET" ? "SECRET_1" : base;
    for (let suffix = 2; taken.has(candidate.toUpperCase()); suffix += 1) {
      candidate = `${base}_${suffix}`;
    }
    taken.add(candidate.toUpperCase());
    return candidate;
  });
}

export function isSecretVaultEnvironmentKey(key: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key);
}
