import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  EMPTY_SECRET_VAULT_DRAFT,
  secretVaultDraftFromEntry,
  secretVaultFailureMessage,
  secretVaultSaveInput,
  type SecretVaultDraft,
} from "@t3tools/client-runtime/state/secret-vault";
import type { SecretVaultEntry } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironmentQuery } from "../../state/query";
import { secretVaultEnvironment } from "../../state/secretVault";
import { useAtomCommand } from "../../state/use-atom-command";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { SecretVaultFields } from "../secrets/SecretVaultFields";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";

/** Secrets saved for agents on each selected environment; agents find them with search_secrets. */
export function SettingsSecretsRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { availableTargets, selectedTargets } = useSettingsEnvironmentFilter();
  const environments = selectedTargets.filter(
    (environment) => environment.serverConfig.secretVault === true,
  );
  return (
    <SettingsScreen title={gt("Saved secrets")} menus={[environmentMenu]}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {environments.length > 0 ? (
          environments.map((environment) => (
            <EnvironmentSecrets
              key={environment.environmentId}
              environment={environment}
              title={
                environments.length > 1
                  ? gt("Saved secrets · {environment}", { environment: environment.label })
                  : gt("Saved secrets")
              }
            />
          ))
        ) : (
          <Text className="px-2 text-base text-foreground-muted">
            {availableTargets.length === 0
              ? gt("Connect an environment to see the secrets saved for its agents.")
              : gt("Update T3 Code on the selected environments to save secrets for agents.")}
          </Text>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

type Editing = null | { readonly mode: "add" } | { readonly entry: SecretVaultEntry };

function EnvironmentSecrets(props: {
  readonly environment: SettingsTarget;
  readonly title: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = props.environment;
  // Listing needs the same grant as saving: both are credentials agents read.
  const canManage = useAtomValue(secretVaultEnvironment.save.permissionAtom(environmentId));
  const query = useEnvironmentQuery(
    canManage ? secretVaultEnvironment.list({ environmentId, input: {} }) : null,
  );
  const [editing, setEditing] = useState<Editing>(null);
  const entries = query.data?.entries ?? [];

  if (!canManage) {
    return (
      <SettingsSection
        title={props.title}
        footer={gt("Saving secrets needs a session that can manage providers.")}
      >
        {null}
      </SettingsSection>
    );
  }
  const footer =
    query.error !== null
      ? secretVaultFailureMessage(query.failure, m)
      : query.data?.storage === "keychain"
        ? gt("Sealed with a key kept in the host computer's keychain.")
        : query.data?.storage === "file"
          ? gt("Kept in an owner-only file on this server, which has no keychain.")
          : undefined;
  return (
    <SettingsSection title={props.title} {...(footer === undefined ? {} : { footer })}>
      <View className="gap-3 p-4">
        {entries.length === 0 && query.data !== null ? (
          <Text className="font-sans text-sm text-foreground-muted">
            {gt("No saved secrets yet. Agents find them by tag and key.")}
          </Text>
        ) : null}
        {entries.map((entry) =>
          editing !== null && "entry" in editing && editing.entry.id === entry.id ? (
            <SecretEditor
              key={entry.id}
              environmentId={environmentId}
              entries={entries}
              editing={entry}
              onDone={() => setEditing(null)}
            />
          ) : (
            <View key={entry.id} className="flex-row items-center justify-between gap-3">
              <View className="flex-1 gap-0.5">
                <Text className="font-mono text-sm text-foreground" selectable>
                  {entry.key}
                </Text>
                {entry.injectOnStart ? (
                  <Text className="font-sans text-xs text-foreground-muted">
                    {gt("Auto-inject")}
                  </Text>
                ) : null}
                <Text className="font-sans text-xs text-foreground-muted">
                  {entry.tags.length === 0 ? gt("No tags") : entry.tags.join(" · ")}
                </Text>
              </View>
              <Button
                label={gt("Edit")}
                tone="text"
                size="compact"
                disabled={editing !== null}
                onPress={() => setEditing({ entry })}
              />
            </View>
          ),
        )}
        {editing !== null && "mode" in editing ? (
          <SecretEditor
            environmentId={environmentId}
            entries={entries}
            onDone={() => setEditing(null)}
          />
        ) : (
          <Button
            label={gt("Add secret")}
            tone="secondary"
            fullWidth
            disabled={editing !== null || query.data === null}
            onPress={() => setEditing({ mode: "add" })}
          />
        )}
        {query.error !== null ? (
          <Button label={gt("Try again")} tone="secondary" onPress={query.refresh} />
        ) : null}
      </View>
    </SettingsSection>
  );
}

function SecretEditor(props: {
  readonly environmentId: SettingsTarget["environmentId"];
  readonly entries: ReadonlyArray<SecretVaultEntry>;
  readonly editing?: SecretVaultEntry;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const save = useAtomCommand(secretVaultEnvironment.save, {
    label: "save secret",
    reportFailure: false,
    reportDefect: false,
  });
  const remove = useAtomCommand(secretVaultEnvironment.remove, { label: "remove secret" });
  const [draft, setDraft] = useState<SecretVaultDraft>(
    props.editing === undefined
      ? EMPTY_SECRET_VAULT_DRAFT
      : secretVaultDraftFromEntry(props.editing),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const input = secretVaultSaveInput(draft, props.editing?.id);

  const submit = async () => {
    if (input === null || busy) return;
    setBusy(true);
    setError(null);
    const result = await save({ environmentId: props.environmentId, input }).finally(() =>
      setBusy(false),
    );
    if (result._tag === "Success") {
      props.onDone();
      return;
    }
    setError(secretVaultFailureMessage(squashAtomCommandFailure(result), m));
  };

  return (
    <View className="gap-3 rounded-2xl border border-border p-3">
      <SecretVaultFields
        draft={draft}
        onChange={setDraft}
        entries={props.entries}
        {...(props.editing === undefined ? {} : { editingId: props.editing.id })}
        disabled={busy}
      />
      <ListToggleRow
        label={gt("Inject at agent startup")}
        description={gt(
          "Make this secret available as an environment variable to new supported agent processes in this environment. Running processes keep their current value.",
        )}
        value={draft.injectOnStart}
        disabled={busy}
        onValueChange={(injectOnStart) => setDraft({ ...draft, injectOnStart })}
      />
      {error !== null ? (
        <Text accessibilityRole="alert" className="font-sans text-sm text-danger-foreground">
          {error}
        </Text>
      ) : null}
      <Button
        label={gt("Save secret")}
        tone="primary"
        fullWidth
        disabled={busy || input === null}
        onPress={() => void submit()}
      />
      <View className="flex-row flex-wrap justify-between gap-2">
        <Button label={gt("Cancel")} tone="text" disabled={busy} onPress={props.onDone} />
        {props.editing !== undefined ? (
          <Button
            label={confirmingRemove ? gt("Tap again to remove") : gt("Remove secret")}
            tone="text"
            disabled={busy}
            onPress={() => {
              if (!confirmingRemove) {
                setConfirmingRemove(true);
                return;
              }
              const id = props.editing?.id;
              if (id !== undefined)
                void remove({ environmentId: props.environmentId, input: { id } });
              props.onDone();
            }}
          />
        ) : null}
      </View>
    </View>
  );
}
