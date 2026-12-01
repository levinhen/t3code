import {
  parseSecretVaultTags,
  secretVaultDraftKeyError,
  secretVaultDraftTags,
  secretVaultKeyPreview,
  secretVaultTagSuggestions,
  type SecretVaultDraft,
} from "@t3tools/client-runtime/state/secret-vault";
import { SECRET_VAULT_MAX_TAGS, type SecretVaultEntry } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { EyeIcon, EyeOffIcon, PlusIcon, XIcon } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Label } from "../ui/label";

const MAX_SUGGESTIONS = 8;

/**
 * Value, tags and optional key of a saved secret. Shared by the Settings dialog and the card an
 * agent's search opens, so a secret reads the same wherever it is added.
 */
export function SecretVaultFields(props: {
  readonly idPrefix: string;
  readonly draft: SecretVaultDraft;
  readonly onChange: (draft: SecretVaultDraft) => void;
  readonly entries: ReadonlyArray<SecretVaultEntry>;
  readonly editingId?: SecretVaultEntry["id"];
  readonly disabled?: boolean;
  readonly autoFocusValue?: boolean;
}) {
  const { draft, onChange, idPrefix } = props;
  const gt = useGT();
  const messages = useMessages();
  const [revealed, setRevealed] = useState(false);
  const editing = props.editingId !== undefined;
  const tags = secretVaultDraftTags(draft);
  const keyError = secretVaultDraftKeyError(draft, messages);
  const preview = secretVaultKeyPreview(props.entries, tags, props.editingId);
  const suggestions = secretVaultTagSuggestions(props.entries, draft.tagText, tags).slice(
    0,
    MAX_SUGGESTIONS,
  );
  const full = draft.tags.length >= SECRET_VAULT_MAX_TAGS;

  const commitTagText = () => {
    const typed = parseSecretVaultTags(draft.tagText);
    if (typed.length === 0) return;
    onChange({ ...draft, tags: secretVaultDraftTags(draft), tagText: "" });
  };
  const addTag = (tag: string) =>
    onChange({
      ...draft,
      tags: secretVaultDraftTags({ ...draft, tags: [...draft.tags, tag], tagText: "" }),
      tagText: "",
    });
  const removeTag = (tag: string) =>
    onChange({ ...draft, tags: draft.tags.filter((candidate) => candidate !== tag) });
  const onTagKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" || event.key === "," || event.key === " ") {
      if (draft.tagText.trim() === "") return;
      event.preventDefault();
      commitTagText();
    } else if (event.key === "Backspace" && draft.tagText === "" && draft.tags.length > 0) {
      onChange({ ...draft, tags: draft.tags.slice(0, -1) });
    }
  };

  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor={`${idPrefix}-value`}>
          <T>Value</T>
        </Label>
        <InputGroup>
          <InputGroupInput
            id={`${idPrefix}-value`}
            // A CSS-masked text field still exposes its value to screen readers.
            type={revealed ? "text" : "password"}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            autoFocus={props.autoFocusValue}
            placeholder={
              editing ? gt("Leave empty to keep the saved value") : gt("Paste the secret")
            }
            value={draft.value}
            disabled={props.disabled}
            onChange={(event) => onChange({ ...draft, value: event.currentTarget.value })}
          />
          <InputGroupAddon align="inline-end">
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt("Show value")}
              aria-pressed={revealed}
              disabled={props.disabled}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setRevealed((current) => !current)}
            >
              {revealed ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
            </Button>
          </InputGroupAddon>
        </InputGroup>
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor={`${idPrefix}-tags`}>
          <T>Tags</T>
        </Label>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-lg border border-input bg-background px-2 py-1.5 dark:bg-input/32">
          {draft.tags.map((tag) => (
            <Badge key={tag} variant="secondary" size="lg">
              {tag}
              <button
                type="button"
                className="inline-flex size-4 items-center justify-center rounded-sm hover:bg-accent"
                aria-label={gt("Remove tag {tag}", { tag })}
                disabled={props.disabled}
                onClick={() => removeTag(tag)}
              >
                <XIcon className="size-3" aria-hidden />
              </button>
            </Badge>
          ))}
          <input
            id={`${idPrefix}-tags`}
            className="min-w-24 flex-1 bg-transparent py-0.5 text-sm outline-none placeholder:text-muted-foreground"
            autoComplete="off"
            spellCheck={false}
            placeholder={full ? "" : gt("Add a tag, such as cloudflare")}
            value={draft.tagText}
            disabled={props.disabled || full}
            onChange={(event) => onChange({ ...draft, tagText: event.currentTarget.value })}
            onKeyDown={onTagKeyDown}
            onBlur={commitTagText}
          />
        </div>
        {suggestions.length > 0 && !full ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <span className="text-xs text-muted-foreground">
              <T>Used before:</T>
            </span>
            {suggestions.map((tag) => (
              <Badge
                key={tag}
                variant="outline"
                render={<button type="button" disabled={props.disabled} />}
                onClick={() => addTag(tag)}
              >
                <PlusIcon aria-hidden />
                {tag}
              </Badge>
            ))}
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">
          <T>Agents find a secret by its tags and key.</T>
        </p>
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor={`${idPrefix}-key`}>
          <T>Key (optional)</T>
        </Label>
        <Input
          id={`${idPrefix}-key`}
          font="mono"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={64}
          placeholder={preview}
          value={draft.key}
          disabled={props.disabled}
          aria-invalid={keyError !== null || undefined}
          aria-describedby={keyError !== null ? `${idPrefix}-key-error` : undefined}
          onChange={(event) => onChange({ ...draft, key: event.currentTarget.value })}
        />
        {keyError !== null ? (
          <p id={`${idPrefix}-key-error`} role="alert" className="text-xs text-destructive">
            {keyError}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            <T>
              The name agents use, such as for an environment variable. Empty: made from the tags.
            </T>
          </p>
        )}
      </div>
    </div>
  );
}
