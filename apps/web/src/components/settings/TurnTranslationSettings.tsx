import { useAtomValue } from "@effect/atom-react";
import { turnTranslationFailureMessage } from "@t3tools/client-runtime/state/turn-translation";
import {
  type EnvironmentId,
  isSecretReference,
  MACHINE_TRANSLATOR_NAMES,
  MachineTranslatorConfig,
  type MachineTranslatorKind,
  type SecretReference,
  type TranslationEngine,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { msg, type Msg, T, useGT, useLocale, useMessages, Var } from "gt-react";
import { MoreVertical, PlusIcon } from "lucide-react";
import { useId, useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { turnTranslation } from "../../state/turnTranslation";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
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
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const decodeTranslator = Schema.decodeUnknownOption(MachineTranslatorConfig);

const SERVICES: ReadonlyArray<{
  readonly kind: MachineTranslatorKind;
  readonly keyLabel: string | Msg;
  /** What keeps the service free; T3 Code stops each one short of its free monthly allowance. */
  readonly freeTier: string | Msg;
}> = [
  {
    kind: "google",
    keyLabel: msg("API key"),
    freeTier: msg(
      "T3 Code stops before Google's free monthly credit runs out. It can't see other apps using the same billing account.",
    ),
  },
  {
    kind: "azure",
    keyLabel: msg("Key"),
    freeTier: msg(
      "Use a Free (F0) Translator resource. T3 Code stops before its free monthly characters run out, but can't tell a paid resource apart.",
    ),
  },
  {
    kind: "deepl",
    keyLabel: msg("Authentication key"),
    freeTier: msg(
      "Use a DeepL API Free key; those end in :fx. T3 Code doesn't use paid DeepL API Pro keys.",
    ),
  },
  {
    kind: "tencent",
    keyLabel: msg("SecretKey"),
    freeTier: msg("T3 Code stops before Tencent Cloud's free monthly characters run out."),
  },
];

const translatorName = (config: MachineTranslatorConfig) =>
  config.label ?? MACHINE_TRANSLATOR_NAMES[config.kind];

const ENGINE_LABELS = {
  model: msg("Text generation model"),
  machine: msg("Machine translation"),
} as const;

/** Rows that choose how turns are translated and keep the machine translation services in order. */
export function TurnTranslationSettings({
  environmentId,
  environmentLabel,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly readOnly: boolean;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [editing, setEditing] = useState<MachineTranslatorConfig | "new" | null>(null);
  const [removing, setRemoving] = useState<MachineTranslatorConfig | null>(null);
  const translators = settings.machineTranslators;
  const usage = new Map(
    AsyncResult.getOrElse(useAtomValue(turnTranslation.usageAtom(environmentId)), () => []).map(
      (entry) => [entry.id, entry],
    ),
  );
  const numbers = new Intl.NumberFormat(locale);

  const check = async (config: MachineTranslatorConfig) => {
    const name = translatorName(config);
    const outcome = await turnTranslation.check(appAtomRegistry, {
      environmentId,
      machineTranslatorId: config.id,
      targetLocale: locale,
    });
    if (outcome === null) return;
    if ("translation" in outcome) {
      toastManager.add({
        type: "success",
        title: gt`${{ name }} translates`,
        description: outcome.translation,
      });
    } else {
      toastManager.add({
        type: "error",
        title: gt`${{ name }} could not translate`,
        description: turnTranslationFailureMessage(outcome.failure, messages),
      });
    }
  };

  const move = (index: number, offset: -1 | 1) => {
    const next = [...translators];
    const [moved] = next.splice(index, 1);
    if (moved === undefined) return;
    next.splice(index + offset, 0, moved);
    updateSettings({ machineTranslators: next });
  };

  return (
    <>
      <SettingsSection
        {...setting("translation")}
        headerAction={
          !readOnly ? (
            <Button size="xs" variant="outline" onClick={() => setEditing("new")}>
              <PlusIcon className="size-3" aria-hidden />
              <T>Add service</T>
            </Button>
          ) : null
        }
      >
        <SettingsRow
          {...setting("translation-engine")}
          description={
            settings.translationEngine === "machine"
              ? gt`The first service that is on translates the turn. When it fails or would pass its free monthly allowance, the next one tries.`
              : gt`The text generation model in Threads settings translates the turn.`
          }
          control={
            <Select
              value={settings.translationEngine}
              disabled={readOnly}
              onValueChange={(value) => {
                if (value === "model" || value === "machine") {
                  updateSettings({ translationEngine: value });
                }
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={gt`Translate with`}>
                <SelectValue>
                  {(value: TranslationEngine) => messages(ENGINE_LABELS[value])}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value="model">
                  {messages(ENGINE_LABELS.model)}
                </SelectItem>
                <SelectItem hideIndicator value="machine">
                  {messages(ENGINE_LABELS.machine)}
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
        {translators.length === 0 ? (
          <SettingsRow
            title={gt`No machine translation services yet`}
            description={gt`Add Google Translate, Azure Translator, DeepL, or Tencent Cloud TMT with your own key.`}
          />
        ) : null}
        {translators.map((config, index) => {
          const name = translatorName(config);
          const used = usage.get(config.id);
          return (
            <SettingsRow
              key={config.id}
              title={
                <span className="inline-flex items-center gap-2">
                  <span className="w-4 text-muted-foreground tabular-nums">{index + 1}</span>
                  {name}
                </span>
              }
              description={
                // Indented past the number so it lines up with the name.
                <span className="block truncate ps-6">
                  {[
                    config.enabled ? null : gt`Off`,
                    config.label ? MACHINE_TRANSLATOR_NAMES[config.kind] : null,
                    config.region,
                    used === undefined
                      ? null
                      : used.limit === 0
                        ? gt`Paid key, not used`
                        : gt`${{ used: numbers.format(used.used) }} of ${{ limit: numbers.format(used.limit) }} free characters this month`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              }
              control={
                readOnly ? null : (
                  <div className="flex items-center gap-2">
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            size="icon-sm"
                            variant="ghost-muted"
                            aria-label={gt`More actions for ${{ name }}`}
                          />
                        }
                      >
                        <MoreVertical />
                      </MenuTrigger>
                      <MenuPopup align="end">
                        <MenuItem onClick={() => setEditing(config)}>
                          <T>Edit</T>
                        </MenuItem>
                        <MenuItem onClick={() => void check(config)}>
                          <T>Test</T>
                        </MenuItem>
                        <MenuItem disabled={index === 0} onClick={() => move(index, -1)}>
                          <T>Move up</T>
                        </MenuItem>
                        <MenuItem
                          disabled={index === translators.length - 1}
                          onClick={() => move(index, 1)}
                        >
                          <T>Move down</T>
                        </MenuItem>
                        <MenuItem variant="destructive" onClick={() => setRemoving(config)}>
                          <T>Remove</T>
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                    <Switch
                      checked={config.enabled}
                      onCheckedChange={(enabled) =>
                        updateSettings({
                          machineTranslators: translators.map((entry) =>
                            entry.id === config.id ? { ...entry, enabled } : entry,
                          ),
                        })
                      }
                      aria-label={gt`Enable ${{ name }}`}
                    />
                  </div>
                )
              }
            />
          );
        })}
      </SettingsSection>
      {editing !== null ? (
        <MachineTranslatorDialog
          environmentId={environmentId}
          existing={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSave={(config) => {
            const saved = translators.some((entry) => entry.id === config.id);
            updateSettings(
              {
                machineTranslators: saved
                  ? translators.map((entry) => (entry.id === config.id ? config : entry))
                  : [...translators, config],
              },
              { onSaved: () => void check(config) },
            );
            setEditing(null);
          }}
          newId={(kind) => {
            const taken = new Set(translators.map((entry) => entry.id));
            let id: string = kind;
            for (let suffix = 2; taken.has(id); suffix++) id = `${kind}-${suffix}`;
            return id;
          }}
        />
      ) : null}
      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Remove <Var>{removing ? translatorName(removing) : ""}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This deletes the key stored on <Var>{environmentLabel}</Var>.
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
                if (removing !== null) {
                  updateSettings({
                    machineTranslators: translators.filter((entry) => entry.id !== removing.id),
                  });
                }
                setRemoving(null);
              }}
            >
              <T>Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/** Adds a service or edits one; a saved key arrives redacted, and sending the marker back keeps it. */
function MachineTranslatorDialog({
  environmentId,
  existing,
  onClose,
  onSave,
  newId,
}: {
  readonly environmentId: EnvironmentId;
  readonly existing: MachineTranslatorConfig | null;
  readonly onClose: () => void;
  readonly onSave: (config: MachineTranslatorConfig) => void;
  readonly newId: (kind: MachineTranslatorKind) => string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const formId = useId();
  const [kind, setKind] = useState<MachineTranslatorKind>(existing?.kind ?? "deepl");
  const [label, setLabel] = useState(existing?.label ?? "");
  const [keyId, setKeyId] = useState(existing?.keyId ?? "");
  const [region, setRegion] = useState(existing?.region ?? "");
  const secretSources = useSecretSources(environmentId);
  const [keyDraft, setKeyDraft] = useState<string | SecretReference>(
    isSecretReference(existing?.apiKey) ? existing.apiKey : "",
  );
  const [keyValid, setKeyValid] = useState(true);
  const storedKey = typeof existing?.apiKey === "string" ? existing.apiKey : "";
  const apiKey = typeof keyDraft === "string" ? keyDraft.trim() || storedKey : keyDraft;
  const service = SERVICES.find((entry) => entry.kind === kind) ?? SERVICES[0]!;
  const config = decodeTranslator({
    id: existing?.id ?? newId(kind),
    kind,
    ...(label.trim() ? { label: label.trim() } : {}),
    apiKey,
    ...(kind === "tencent" && keyId.trim() ? { keyId: keyId.trim() } : {}),
    ...((kind === "azure" || kind === "tencent") && region.trim() ? { region: region.trim() } : {}),
    enabled: existing?.enabled ?? true,
  });
  const canSave =
    keyValid &&
    Option.isSome(config) &&
    apiKey !== "" &&
    (kind !== "tencent" || config.value.keyId !== undefined);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {existing
              ? gt`Edit ${{ name: translatorName(existing) }}`
              : gt`Add a machine translation service`}
          </DialogTitle>
          <DialogDescription>
            <T>
              Your key is stored on this environment. Saving sends a test sentence to the service.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (canSave && Option.isSome(config)) onSave(config.value);
            }}
          >
            {existing === null ? (
              <div className="grid gap-1.5">
                <span className="text-sm font-medium">
                  <T>Service</T>
                </span>
                <div role="radiogroup" aria-label={gt`Service`} className="grid grid-cols-2 gap-2">
                  {SERVICES.map((candidate) => {
                    const selected = candidate.kind === kind;
                    return (
                      <button
                        key={candidate.kind}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={
                          selected
                            ? "rounded-lg border border-primary bg-primary/5 px-2 py-2.5 text-sm font-medium text-foreground ring-1 ring-primary ring-inset outline-none focus-visible:ring-2 focus-visible:ring-inset"
                            : "rounded-lg border bg-background px-2 py-2.5 text-sm text-muted-foreground outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                        }
                        onClick={() => setKind(candidate.kind)}
                      >
                        {MACHINE_TRANSLATOR_NAMES[candidate.kind]}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
            {kind === "tencent" ? (
              <div className="grid gap-1.5">
                <Label htmlFor="machine-translator-key-id">SecretId</Label>
                <Input
                  id="machine-translator-key-id"
                  value={keyId}
                  autoFocus
                  onChange={(event) => setKeyId(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
            ) : null}
            <div className="grid gap-1.5">
              <Label htmlFor="machine-translator-key">{messages(service.keyLabel)}</Label>
              <SecretSourceInput
                id="machine-translator-key"
                aria-label={messages(service.keyLabel)}
                value={keyDraft}
                configured={storedKey !== ""}
                sources={secretSources}
                onChange={(event) => setKeyDraft(event.target.value)}
                onSecretChange={(secret) => setKeyDraft(secret ?? "")}
                onValidityChange={setKeyValid}
                // Focus lands here rather than on the first service, which would look chosen.
                autoFocus={kind !== "tencent"}
              />
              <p className="text-muted-foreground text-xs">{messages(service.freeTier)}</p>
            </div>
            {kind === "azure" || kind === "tencent" ? (
              <div className="grid gap-1.5">
                <Label htmlFor="machine-translator-region">
                  {kind === "azure" ? gt`Region (optional)` : gt`Region`}
                </Label>
                <Input
                  id="machine-translator-region"
                  placeholder={kind === "azure" ? "eastasia" : "ap-guangzhou"}
                  value={region}
                  onChange={(event) => setRegion(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
                <p className="text-muted-foreground text-xs">
                  {kind === "azure"
                    ? gt`The region of your Translator resource. Leave it empty for a global resource.`
                    : gt`Leave it empty for ap-guangzhou.`}
                </p>
              </div>
            ) : null}
            <div className="grid gap-1.5">
              <Label htmlFor="machine-translator-label">
                <T>Name (optional)</T>
              </Label>
              <Input
                id="machine-translator-label"
                placeholder={MACHINE_TRANSLATOR_NAMES[kind]}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </div>
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={!canSave}>
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
