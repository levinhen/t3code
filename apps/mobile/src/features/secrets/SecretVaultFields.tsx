import {
  parseSecretVaultTags,
  secretVaultDraftKeyError,
  secretVaultDraftTags,
  secretVaultKeyPreview,
  secretVaultTagSuggestions,
  type SecretVaultDraft,
} from "@t3tools/client-runtime/state/secret-vault";
import { SECRET_VAULT_MAX_TAGS, type SecretVaultEntry } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { SecretTextInput } from "../../components/ui/SecretTextInput";

const MAX_SUGGESTIONS = 8;

/** Value, tags and optional key of a saved secret, shared by Settings and an agent's card. */
export function SecretVaultFields(props: {
  readonly draft: SecretVaultDraft;
  readonly onChange: (draft: SecretVaultDraft) => void;
  readonly entries: ReadonlyArray<SecretVaultEntry>;
  readonly editingId?: SecretVaultEntry["id"];
  readonly disabled?: boolean;
}) {
  const { draft, onChange } = props;
  const gt = useGT();
  const m = useMessages();
  const editing = props.editingId !== undefined;
  const tags = secretVaultDraftTags(draft);
  const keyError = secretVaultDraftKeyError(draft, m);
  const preview = secretVaultKeyPreview(props.entries, tags, props.editingId);
  const suggestions = secretVaultTagSuggestions(props.entries, draft.tagText, tags).slice(
    0,
    MAX_SUGGESTIONS,
  );
  const full = draft.tags.length >= SECRET_VAULT_MAX_TAGS;
  const commitTagText = () => {
    if (parseSecretVaultTags(draft.tagText).length === 0) return;
    onChange({ ...draft, tags: secretVaultDraftTags(draft), tagText: "" });
  };

  return (
    <View className="gap-3">
      <View className="gap-1.5">
        <Text className="font-t3-medium text-sm text-foreground-muted">
          {gt("Value", { $context: "noun, the secret's value" })}
        </Text>
        <SecretTextInput
          accessibilityLabel={gt("Value", { $context: "noun, the secret's value" })}
          secret
          placeholder={editing ? gt("Leave empty to keep the saved value") : gt("Paste the secret")}
          value={draft.value}
          onChangeText={(value) => onChange({ ...draft, value })}
          onSubmitEditing={(value) => onChange({ ...draft, value })}
          editable={!props.disabled}
          returnKeyType="next"
        />
      </View>
      <View className="gap-1.5">
        <Text className="font-t3-medium text-sm text-foreground-muted">{gt("Tags")}</Text>
        {draft.tags.length > 0 ? (
          <View className="flex-row flex-wrap gap-2">
            {draft.tags.map((tag) => (
              <Chip
                key={tag}
                label={tag}
                size="small"
                selected
                trailingIcon="xmark"
                accessibilityLabel={gt("Remove tag {tag}", { tag })}
                disabled={props.disabled}
                onPress={() =>
                  onChange({ ...draft, tags: draft.tags.filter((candidate) => candidate !== tag) })
                }
              />
            ))}
          </View>
        ) : null}
        {full ? null : (
          <TextInput
            accessibilityLabel={gt("Add a tag")}
            placeholder={gt("Add a tag, such as cloudflare")}
            value={draft.tagText}
            onChangeText={(tagText) => {
              // A space or comma ends a tag, as on the keyboard of the web form.
              if (/[,\s]$/u.test(tagText)) {
                onChange({
                  ...draft,
                  tags: secretVaultDraftTags({ ...draft, tagText }),
                  tagText: "",
                });
              } else {
                onChange({ ...draft, tagText });
              }
            }}
            onSubmitEditing={commitTagText}
            onBlur={commitTagText}
            editable={!props.disabled}
            autoCorrect={false}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            returnKeyType="done"
          />
        )}
        {suggestions.length > 0 && !full ? (
          <View className="flex-row flex-wrap gap-2">
            {suggestions.map((tag) => (
              <Chip
                key={tag}
                label={tag}
                size="small"
                icon="plus"
                accessibilityLabel={gt("Add tag {tag}", { tag })}
                disabled={props.disabled}
                onPress={() =>
                  onChange({
                    ...draft,
                    tags: secretVaultDraftTags({
                      ...draft,
                      tags: [...draft.tags, tag],
                      tagText: "",
                    }),
                    tagText: "",
                  })
                }
              />
            ))}
          </View>
        ) : null}
        <Text className="font-sans text-xs text-foreground-muted">
          {gt("Agents find a secret by its tags and key.")}
        </Text>
      </View>
      <View className="gap-1.5">
        <Text className="font-t3-medium text-sm text-foreground-muted">{gt("Key (optional)")}</Text>
        <TextInput
          accessibilityLabel={gt("Key (optional)")}
          placeholder={preview}
          value={draft.key}
          onChangeText={(key) => onChange({ ...draft, key })}
          editable={!props.disabled}
          autoCorrect={false}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          maxLength={64}
          className="font-mono"
        />
        <Text
          className={
            keyError === null
              ? "font-sans text-xs text-foreground-muted"
              : "font-sans text-xs text-danger-foreground"
          }
        >
          {keyError ??
            gt(
              "The name agents use, such as for an environment variable. Empty: made from the tags.",
            )}
        </Text>
      </View>
    </View>
  );
}
