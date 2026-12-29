import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  EMPTY_SECRET_VAULT_DRAFT,
  secretVaultDraftFromEntry,
  secretVaultFailureMessage,
  secretVaultSaveInput,
  type SecretVaultDraft,
} from "@t3tools/client-runtime/state/secret-vault";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecretVaultEntry } from "@t3tools/contracts/secretVault";
import { T, useGT, useMessages, Var } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { secretVaultEnvironment } from "../../state/secretVault";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Skeleton } from "../ui/skeleton";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { SecretVaultFields } from "./SecretVaultFields";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** Secrets saved for this environment's agents, which find them with `search_secrets`. */
export function SavedSecretsSection({
  environmentId,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  // Listing needs the same grant as saving: both are credentials agents read.
  const canManage = useAtomValue(secretVaultEnvironment.save.permissionAtom(environmentId));
  const query = useEnvironmentQuery(
    canManage ? secretVaultEnvironment.list({ environmentId, input: {} }) : null,
  );
  const [dialog, setDialog] = useState<
    null | { readonly mode: "add" } | { readonly mode: "edit"; readonly entry: SecretVaultEntry }
  >(null);
  const entries = query.data?.entries ?? [];
  const editable = canManage && !readOnly && query.data !== null;

  const body = (() => {
    if (!canManage) {
      return (
        <SettingsRow
          title={gt`Saved secrets need the providers permission.`}
          description={gt`Sign in with a session that can manage providers to see or add them.`}
        />
      );
    }
    if (query.data === null && query.isPending) {
      return (
        <div className="grid gap-3 px-4 py-3">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-8 w-full" />
        </div>
      );
    }
    if (query.data === null && query.error !== null) {
      return (
        <SettingsRow
          title={gt`Could not load saved secrets`}
          description={secretVaultFailureMessage(query.failure ?? null, messages)}
          control={
            <Button size="xs" variant="outline" onClick={query.refresh}>
              <T>Retry</T>
            </Button>
          }
        />
      );
    }
    if (entries.length === 0) {
      return (
        <SettingsRow
          title={gt`No saved secrets yet.`}
          description={gt`Add one here, or keep one when an agent asks for it. Agents find them by tag and key.`}
        />
      );
    }
    return entries.map((entry) => (
      <SettingsRow
        key={entry.id}
        title={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm wrap-anywhere">{entry.key}</span>
            {entry.injectOnStart ? (
              <Badge variant="outline">
                <T>Auto-inject</T>
              </Badge>
            ) : null}
          </span>
        }
        description={
          entry.tags.length === 0 ? (
            <T>No tags</T>
          ) : (
            <span className="flex min-w-0 flex-wrap gap-1">
              {entry.tags.map((tag) => (
                <Badge key={tag} variant="secondary">
                  {tag}
                </Badge>
              ))}
            </span>
          )
        }
        control={
          editable ? (
            <div className="flex items-center gap-1">
              <Button size="xs" variant="ghost" onClick={() => setDialog({ mode: "edit", entry })}>
                <T>Edit</T>
              </Button>
              <RemoveSavedSecretButton environmentId={environmentId} entry={entry} />
            </div>
          ) : null
        }
      />
    ));
  })();

  return (
    <>
      <SettingsSection
        {...setting("saved-secrets")}
        headerAction={
          editable ? (
            <Button size="xs" variant="outline" onClick={() => setDialog({ mode: "add" })}>
              <PlusIcon className="size-3" aria-hidden />
              <T>Add secret</T>
            </Button>
          ) : null
        }
      >
        {readOnly ? (
          <p className="px-4 pt-3 text-xs text-muted-foreground">
            <T>Environment-wide setting. Select an environment to change it.</T>
          </p>
        ) : null}
        {body}
        {query.data !== null ? (
          <p className="px-4 pb-3 text-xs text-muted-foreground">
            {query.data.storage === "keychain" ? (
              <T>Sealed with a key kept in this computer's keychain.</T>
            ) : (
              <T>Kept in an owner-only file on this server, which has no keychain.</T>
            )}
          </p>
        ) : null}
      </SettingsSection>
      {dialog !== null && editable ? (
        <SecretVaultDialog
          environmentId={environmentId}
          entries={entries}
          {...(dialog.mode === "edit" ? { editing: dialog.entry } : {})}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </>
  );
}

/** Mounted per open, so each open starts from a fresh draft. */
function SecretVaultDialog({
  environmentId,
  entries,
  editing,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly entries: ReadonlyArray<SecretVaultEntry>;
  readonly editing?: SecretVaultEntry;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const save = useAtomCommand(secretVaultEnvironment.save, {
    label: "save secret",
    // The failure cause holds the value; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const [draft, setDraft] = useState<SecretVaultDraft>(
    editing === undefined ? EMPTY_SECRET_VAULT_DRAFT : secretVaultDraftFromEntry(editing),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = secretVaultSaveInput(draft, editing?.id);

  const submit = async () => {
    if (input === null || busy) return;
    setBusy(true);
    setError(null);
    const result = await save({ environmentId, input }).finally(() => setBusy(false));
    if (result._tag === "Success") {
      onClose();
      return;
    }
    setError(secretVaultFailureMessage(squashAtomCommandFailure(result), messages));
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {editing === undefined ? gt`Add a secret` : gt`Edit ${{ key: editing.key }}`}
          </DialogTitle>
          <DialogDescription>
            <T>
              Agents in this environment can find it with search_secrets, or receive it as an
              environment variable if enabled. The value is never added to the chat.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id="secret-vault-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <SecretVaultFields
              idPrefix="secret-vault"
              draft={draft}
              onChange={setDraft}
              entries={entries}
              {...(editing === undefined ? {} : { editingId: editing.id })}
              disabled={busy}
              autoFocusValue
            />
            <div className="mt-4 flex items-start gap-3 rounded-lg border border-border p-3">
              <div className="min-w-0 flex-1 space-y-1">
                <Label htmlFor="secret-vault-auto-inject">
                  <T>Inject at agent startup</T>
                </Label>
                <p id="secret-vault-auto-inject-help" className="text-xs text-muted-foreground">
                  <T>
                    Make this secret available as an environment variable to new supported agent
                    processes in this environment. Running processes keep their current value.
                  </T>
                </p>
              </div>
              <Switch
                id="secret-vault-auto-inject"
                aria-describedby="secret-vault-auto-inject-help"
                checked={draft.injectOnStart}
                disabled={busy}
                onCheckedChange={(injectOnStart) => setDraft({ ...draft, injectOnStart })}
              />
            </div>
            {error !== null ? (
              <p role="alert" className="mt-3 text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form="secret-vault-form" disabled={input === null || busy}>
            <T>Save secret</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function RemoveSavedSecretButton({
  environmentId,
  entry,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: SecretVaultEntry;
}) {
  const remove = useAtomCommand(secretVaultEnvironment.remove, { label: "remove secret" });
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="xs" variant="ghost" onClick={() => setOpen(true)}>
        <T>Remove</T>
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Remove <Var>{entry.key}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                Agents will no longer find it. Files they were already given are deleted within a
                day.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                setOpen(false);
                void remove({ environmentId, input: { id: entry.id } });
              }}
            >
              <T>Remove secret</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
