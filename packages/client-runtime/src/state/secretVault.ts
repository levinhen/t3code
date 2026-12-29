import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { SecretRequestAnswerInput } from "@t3tools/contracts/secretRequest";
import { assignSecretVaultKeys, isSecretVaultEnvironmentKey, normalizeSecretVaultTag, SECRET_VAULT_MAX_TAGS, type SecretVaultEntry, type SecretVaultSaveInput } from "@t3tools/contracts/secretVault";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as Persistence from "../platform/persistence.ts";

/**
 * Secrets saved for agents, per environment. Values never come back: the list carries keys and
 * tags only, and every save or removal refreshes it.
 */
export function createSecretVaultEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | Persistence.EnvironmentCacheStore | R, E>,
) {
  const commandScheduler = createAtomCommandScheduler();
  const list = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:secret-vault:list",
    tag: WS_METHODS.secretVaultList,
  });
  const refresh = (environmentId: Parameters<typeof list>[0]["environmentId"]) =>
    list({ environmentId, input: {} });
  const serialPerEnvironment = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };
  return {
    list,
    save: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:secret-vault:save",
      tag: WS_METHODS.secretVaultSave,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSettled: (target, registry) =>
        Effect.sync(() => registry.refresh(refresh(target.environmentId))),
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:secret-vault:remove",
      tag: WS_METHODS.secretVaultRemove,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSettled: (target, registry) =>
        Effect.sync(() => registry.refresh(refresh(target.environmentId))),
    }),
    refresh,
  };
}

/** Tags already in use, most used first, that start with what the user is typing. */
export function secretVaultTagSuggestions(
  entries: ReadonlyArray<Pick<SecretVaultEntry, "tags">>,
  typed: string,
  chosen: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const prefix = normalizeSecretVaultTag(typed);
  const counts = new Map<string, number>();
  for (const entry of entries) {
    for (const tag of entry.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([tag]) => !chosen.includes(tag) && tag.startsWith(prefix))
    .sort(
      ([left, leftCount], [right, rightCount]) =>
        rightCount - leftCount || left.localeCompare(right),
    )
    .map(([tag]) => tag);
}

/** Tags typed as one line, split on commas and spaces the way the server stores them. */
export function parseSecretVaultTags(text: string): ReadonlyArray<string> {
  return [
    ...new Set(
      text
        .split(/[,\s]+/u)
        .map(normalizeSecretVaultTag)
        .filter((tag) => tag !== ""),
    ),
  ];
}

/** The key a secret with these tags and no custom key gets, beside the other saved ones. */
export function secretVaultKeyPreview(
  entries: ReadonlyArray<SecretVaultEntry>,
  tags: ReadonlyArray<string>,
  editingId?: SecretVaultEntry["id"],
): string {
  const others = entries.flatMap((entry) =>
    entry.id === editingId
      ? []
      : [{ key: entry.customKey ? entry.key : undefined, tags: entry.tags }],
  );
  // The entry being edited keeps its place in line; a new one goes last.
  const index =
    editingId === undefined ? others.length : entries.findIndex((entry) => entry.id === editingId);
  const ordered = [...others];
  ordered.splice(index < 0 ? others.length : index, 0, { key: undefined, tags });
  return assignSecretVaultKeys(ordered)[index < 0 ? others.length : index]!;
}

/** What the add and edit forms hold; a tag still being typed counts when saved. */
export interface SecretVaultDraft {
  readonly value: string;
  readonly key: string;
  readonly tags: ReadonlyArray<string>;
  readonly tagText: string;
  readonly injectOnStart: boolean;
}

export const EMPTY_SECRET_VAULT_DRAFT: SecretVaultDraft = {
  value: "",
  key: "",
  tags: [],
  tagText: "",
  injectOnStart: false,
};

/** An edit starts without the value, which never comes back from the server. */
export function secretVaultDraftFromEntry(entry: SecretVaultEntry): SecretVaultDraft {
  return {
    value: "",
    key: entry.customKey ? entry.key : "",
    tags: entry.tags,
    tagText: "",
    injectOnStart: entry.injectOnStart ?? false,
  };
}

export function secretVaultDraftTags(draft: SecretVaultDraft): ReadonlyArray<string> {
  return [...new Set([...draft.tags, ...parseSecretVaultTags(draft.tagText)])].slice(
    0,
    SECRET_VAULT_MAX_TAGS,
  );
}

const KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

export function secretVaultDraftKeyError(
  draft: SecretVaultDraft,
  resolve: M = mSource,
): string | null {
  const key = draft.key.trim();
  if (draft.injectOnStart && key !== "" && !isSecretVaultEnvironmentKey(key)) {
    return resolve(msg("Use a valid environment variable name to inject this secret."));
  }
  if (key === "" || (key.length <= 64 && KEY_PATTERN.test(key))) return null;
  return resolve(msg("Use letters, digits, _ . or -, starting with a letter or _."));
}

/** Null until the draft can be saved; a new secret needs its value, an edit keeps the old one. */
export function secretVaultSaveInput(
  draft: SecretVaultDraft,
  editingId?: SecretVaultEntry["id"],
): SecretVaultSaveInput | null {
  if (secretVaultDraftKeyError(draft) !== null) return null;
  const value = draft.value.trim();
  if (editingId === undefined && value === "") return null;
  const key = draft.key.trim();
  return {
    ...(editingId === undefined ? {} : { id: editingId }),
    ...(value === "" ? {} : { value }),
    key: key === "" ? null : key,
    tags: secretVaultDraftTags(draft),
    injectOnStart: draft.injectOnStart,
  };
}

const VAULT_FAILURE_MESSAGES = {
  locked: msg(
    "Saved secrets are locked. They were sealed with a keychain key this server was not given: open the T3 Code desktop app that saved them.",
  ),
  not_found: msg("That saved secret no longer exists."),
  key_taken: msg("Another saved secret already uses that key."),
  value_required: msg("Enter the secret's value."),
  invalid_environment_key: msg("Use a valid environment variable name to inject this secret."),
  invalid_environment_value: msg("An environment variable cannot contain a null character."),
  store_failed: msg("Could not save the secret."),
  read_failed: msg("Could not read saved secrets."),
} as const;

/**
 * Saved-secret errors in the UI language. Anything that is not a known server error gets generic
 * copy, so a typed value can never surface in the UI.
 */
export function secretVaultFailureMessage(
  failure: unknown,
  resolve: M = mSource,
): string {
  if (typeof failure === "object" && failure !== null && "_tag" in failure) {
    if (
      failure._tag === "SecretVaultError" &&
      "reason" in failure &&
      typeof failure.reason === "string" &&
      Object.hasOwn(VAULT_FAILURE_MESSAGES, failure.reason)
    ) {
      return resolve(VAULT_FAILURE_MESSAGES[failure.reason as keyof typeof VAULT_FAILURE_MESSAGES]);
    }
    if (
      failure._tag === "EnvironmentAuthorizationError" &&
      "message" in failure &&
      typeof failure.message === "string"
    ) {
      return failure.message;
    }
  }
  return resolve(msg("Could not save the secret. Try again."));
}

/** The answer to a `search_secrets` card: the secret the user added, kept for later or used once. */
export function secretVaultRequestAnswer(
  item: Pick<
    Extract<OrchestrationV2TurnItem, { readonly type: "secret_request" }>,
    "id" | "threadId"
  >,
  draft: SecretVaultDraft,
  keep: boolean,
): SecretRequestAnswerInput | null {
  if (secretVaultDraftKeyError(draft) !== null) return null;
  const secret = draft.value.trim();
  if (secret === "") return null;
  const key = draft.key.trim();
  return {
    threadId: item.threadId,
    turnItemId: item.id,
    answer: {
      type: "vault",
      secret,
      ...(key === "" ? {} : { key }),
      tags: secretVaultDraftTags(draft),
      keep,
    },
  };
}
