import { useAtomValue } from "@effect/atom-react";
import { agentLibraryFailureMessage } from "@t3tools/client-runtime/state/agent-library";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AGENT_LIBRARY_DRIVERS, type AgentLibraryDriver, type AgentLibraryNativeMcpConfig, type AgentLibraryNativeMcpSkip } from "@t3tools/contracts/agentLibrary";
import { type McpServerConfig, mcpServerTransportSummary } from "@t3tools/contracts/agentTools";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { MoreHorizontalIcon, PencilIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { Fragment, useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { agentLibraryEnvironment } from "../../state/agentLibrary";
import { useEnvironmentQuery } from "../../state/query";
import { recordBehavior } from "../../state/behaviorLog";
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
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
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
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { DRIVER_NAMES, DriverLogo } from "./agentLibraryDrivers";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import {
  EMPTY_MCP_SERVER_DRAFT,
  type McpServerDraft,
  type McpServerDraftProblem,
  mcpServerConfigFromDraft,
  mcpServerDraftFromConfig,
  mcpServerDraftProblem,
  newMcpVariableDraft,
} from "./agentLibraryMcp.logic";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

// Names the server's own docs use; never translated.
const VARIABLE_NAME_EXAMPLES = { stdio: "API_KEY", http: "Authorization" } as const;

type ServerDialog =
  | { readonly mode: "add" }
  | { readonly mode: "edit"; readonly name: string; readonly config: McpServerConfig };

export function McpServersSection({
  environmentId,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
}) {
  const setting = useSearchableSetting();
  const servers = useEnvironmentSettings(environmentId, (settings) => settings.mcpServers);
  const [dialog, setDialog] = useState<ServerDialog | null>(null);
  const entries = Object.entries(servers).toSorted(([left], [right]) => left.localeCompare(right));

  return (
    <>
      <SettingsSection
        {...setting("agent-library-mcp")}
        headerAction={
          readOnly ? null : (
            <Button size="xs" variant="ghost" onClick={() => setDialog({ mode: "add" })}>
              <PlusIcon />
              <T>Add server</T>
            </Button>
          )
        }
      >
        {entries.length === 0 ? (
          <SettingsRow
            title={<T>No MCP servers yet.</T>}
            description={
              <T>
                T3 Code adds these to the agent sessions it starts, beside the servers each agent
                loads from its own config.
              </T>
            }
          />
        ) : (
          entries.map(([name, config]) => (
            <McpServerRow
              key={name}
              environmentId={environmentId}
              name={name}
              config={config}
              readOnly={readOnly}
              onEdit={() => setDialog({ mode: "edit", name, config })}
            />
          ))
        )}
        {dialog !== null ? (
          <McpServerDialog
            environmentId={environmentId}
            takenNames={dialog.mode === "add" ? entries.map(([name]) => name) : []}
            editing={dialog.mode === "edit" ? dialog : undefined}
            onClose={() => setDialog(null)}
          />
        ) : null}
      </SettingsSection>
      <NativeMcpServers environmentId={environmentId} t3Servers={servers} readOnly={readOnly} />
    </>
  );
}

function NativeMcpServers({
  environmentId,
  t3Servers,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly t3Servers: Readonly<Record<string, unknown>>;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canImport = useAtomValue(
    agentLibraryEnvironment.importMcpServer.permissionAtom(environmentId),
  );
  const query = useEnvironmentQuery(
    agentLibraryEnvironment.nativeMcpServers({ environmentId, input: {} }),
  );
  const importServer = useAtomCommand(agentLibraryEnvironment.importMcpServer, {
    reportFailure: false,
  });
  const configs = query.data?.configs ?? [];
  if (configs.length === 0) return null;
  const count = configs.reduce((total, config) => total + config.servers.length, 0);

  const runImport = async (config: AgentLibraryNativeMcpConfig, name: string) => {
    const result = await importServer({ environmentId, input: { driver: config.driver, name } });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not import ${{ name }}`,
        description: agentLibraryFailureMessage(squashAtomCommandFailure(result), messages),
      });
      return;
    }
    recordBehavior("skills_mcp_page.action", { environmentId, data: { action: "import_mcp" } });
    const holders = result.value.disabledProviders;
    const keep = holders.map((driver) => DRIVER_NAMES[driver]).join(", ");
    const source = DRIVER_NAMES[config.driver];
    toastManager.add({
      type: "success",
      title: gt`Imported as ${{ name: result.value.name }}`,
      description: [
        result.value.moved
          ? gt`It left ${{ provider: source }}'s config, which now gets T3 Code's copy, so its switch here decides for ${{ provider: source }} too.`
          : null,
        holders.length === 0
          ? null
          : holders.length === 1
            ? gt`${{ provider: keep }} keeps its own copy, so T3 Code doesn't add it to its sessions.`
            : gt`${{ providers: keep }} keep their own copy, so T3 Code doesn't add it to their sessions.`,
      ]
        .filter((line) => line !== null)
        .join(" "),
    });
  };

  return (
    <FoldedSettingsSection
      id="agent-library-native-mcp"
      headerPlacement="outside"
      title={gt`In the providers' own configs (${{ count }})`}
    >
      <SettingsRow
        title={<T>Copy T3 Code's servers</T>}
        description={
          <T>
            Turn on a provider to copy T3 Code's servers into its config for use outside T3 Code. T3
            Code keeps the copies current and removes them when turned off. Secrets are written as
            plain text.
          </T>
        }
      />
      {configs.map((config) => (
        <Fragment key={config.driver}>
          <NativeMcpConfigRow environmentId={environmentId} config={config} readOnly={readOnly} />
          {config.servers.map((server) => (
            <SettingsRow
              key={`${config.driver}:${server.name}`}
              className="ps-9 sm:ps-10"
              title={<span className="font-mono text-sm wrap-anywhere">{server.name}</span>}
              description={
                <span className="line-clamp-1 font-mono wrap-anywhere">{server.summary}</span>
              }
              control={
                <>
                  {server.enabled ? null : (
                    <span className="text-xs text-muted-foreground">
                      <T>Off</T>
                    </span>
                  )}
                  {server.copied ? (
                    <span className="text-xs text-muted-foreground">
                      <T>Copied from T3 Code</T>
                    </span>
                  ) : server.importName === undefined ? (
                    <span className="text-xs text-muted-foreground">
                      <T>T3 Code can't run this kind</T>
                    </span>
                  ) : server.importName in t3Servers ? (
                    <span className="text-xs text-muted-foreground">
                      <T>In T3 Code</T>
                    </span>
                  ) : (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={readOnly || !canImport}
                      onClick={() => void runImport(config, server.name)}
                    >
                      <T>Import</T>
                    </Button>
                  )}
                </>
              }
            />
          ))}
        </Fragment>
      ))}
    </FoldedSettingsSection>
  );
}

function NativeMcpConfigRow({
  environmentId,
  config,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly config: AgentLibraryNativeMcpConfig;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canChange = useAtomValue(
    agentLibraryEnvironment.setNativeMcpCopies.permissionAtom(environmentId),
  );
  const setCopies = useAtomCommand(agentLibraryEnvironment.setNativeMcpCopies, {
    reportFailure: false,
  });
  const syncCopies = useAtomCommand(agentLibraryEnvironment.syncNativeMcpCopies, {
    reportFailure: false,
  });
  const provider = DRIVER_NAMES[config.driver];
  const editable = !readOnly && canChange;
  const report = (title: string, failure: unknown) =>
    toastManager.add({
      type: "error",
      title,
      description: agentLibraryFailureMessage(failure, messages),
    });
  const setEnabled = async (enabled: boolean) => {
    const result = await setCopies({ environmentId, input: { driver: config.driver, enabled } });
    if (result._tag === "Failure") {
      report(
        enabled
          ? gt`Could not copy servers into ${{ provider }}'s config`
          : gt`Could not remove the copies from ${{ provider }}'s config`,
        squashAtomCommandFailure(result),
      );
    }
  };
  const update = async () => {
    const result = await syncCopies({ environmentId, input: {} });
    if (result._tag === "Failure") {
      report(gt`Could not update the copies`, squashAtomCommandFailure(result));
    }
  };
  const skipped = config.copies.skipped
    .map((skip) => `${skip.name} (${skipReason(skip.reason, provider, gt)})`)
    .join(", ");

  return (
    <SettingsRow
      title={
        <span className="flex items-center gap-2">
          <DriverLogo driver={config.driver} />
          {provider}
        </span>
      }
      description={
        <>
          <span className="font-mono wrap-anywhere">{config.path}</span>
          {config.state === "unreadable" ? (
            <span className="block text-destructive-foreground">
              <T>T3 Code can't read this file.</T>
            </span>
          ) : null}
          {skipped.length > 0 ? (
            <span className="block">{gt`Not copied: ${{ servers: skipped }}`}</span>
          ) : null}
        </>
      }
      control={
        <>
          {config.copies.stale ? (
            <Button size="xs" variant="outline" disabled={!editable} onClick={() => void update()}>
              <T>Update copies</T>
            </Button>
          ) : null}
          <Switch
            checked={config.copies.enabled}
            disabled={!editable || config.state === "unreadable"}
            onCheckedChange={(checked) => void setEnabled(checked)}
            aria-label={gt`Copy T3 Code's servers into ${{ provider }}'s config`}
          />
        </>
      }
    />
  );
}

function skipReason(
  reason: AgentLibraryNativeMcpSkip["reason"],
  provider: string,
  gt: ReturnType<typeof useGT>,
): string {
  switch (reason) {
    case "taken":
      return gt`${{ provider }} has its own`;
    case "variables":
      return gt`${{ provider }} can't read its variables`;
    case "oauth":
      return gt`uses an OAuth client`;
  }
}

function McpServerRow({
  environmentId,
  name,
  config,
  readOnly,
  onEdit,
}: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly config: McpServerConfig;
  readonly readOnly: boolean;
  readonly onEdit: () => void;
}) {
  const gt = useGT();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [removing, setRemoving] = useState(false);
  const disabled = new Set<string>(config.disabledProviders ?? []);

  return (
    <SettingsRow
      title={<span className="font-mono text-sm wrap-anywhere">{name}</span>}
      description={
        <span className="line-clamp-1 font-mono wrap-anywhere">
          {mcpServerTransportSummary(config.transport)}
        </span>
      }
      control={
        <>
          <span className="flex items-center gap-1.5">
            {AGENT_LIBRARY_DRIVERS.map((driver) => {
              const label = disabled.has(driver)
                ? gt`${{ provider: DRIVER_NAMES[driver] }} doesn't get it.`
                : gt`${{ provider: DRIVER_NAMES[driver] }} gets it.`;
              return (
                <SharedTooltipTrigger
                  key={driver}
                  label={label}
                  render={
                    <span
                      tabIndex={0}
                      aria-label={label}
                      className="inline-flex rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    />
                  }
                >
                  <DriverLogo driver={driver} muted={disabled.has(driver)} />
                </SharedTooltipTrigger>
              );
            })}
          </span>
          <Switch
            checked={config.enabled}
            disabled={readOnly}
            onCheckedChange={(enabled) =>
              updateSettings({ mcpServers: { [name]: { ...config, enabled } } })
            }
            aria-label={gt`Add ${{ name }} to agent sessions`}
          />
          {readOnly ? null : (
            <Menu>
              <MenuTrigger
                render={
                  <Button size="icon-xs" variant="ghost" aria-label={gt`Actions for ${{ name }}`} />
                }
              >
                <MoreHorizontalIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={onEdit}>
                  <PencilIcon />
                  <T>Edit</T>
                </MenuItem>
                <MenuSeparator />
                <MenuItem variant="destructive" onClick={() => setRemoving(true)}>
                  <Trash2Icon />
                  <T>Remove</T>
                </MenuItem>
              </MenuPopup>
            </Menu>
          )}
          <AlertDialog open={removing} onOpenChange={setRemoving}>
            <AlertDialogPopup>
              <AlertDialogHeader>
                <AlertDialogTitle>{gt`Remove ${{ name }}?`}</AlertDialogTitle>
                <AlertDialogDescription>
                  <T>
                    New agent sessions stop getting it, and its saved keys are deleted. Servers in
                    the agents' own configs aren't affected.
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
                    setRemoving(false);
                    updateSettings({ mcpServers: { [name]: null } });
                  }}
                >
                  <T>Remove</T>
                </Button>
              </AlertDialogFooter>
            </AlertDialogPopup>
          </AlertDialog>
        </>
      }
    />
  );
}

function McpServerDialog({
  environmentId,
  takenNames,
  editing,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly takenNames: ReadonlyArray<string>;
  readonly editing: { readonly name: string; readonly config: McpServerConfig } | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [draft, setDraft] = useState<McpServerDraft>(
    editing === undefined
      ? EMPTY_MCP_SERVER_DRAFT
      : mcpServerDraftFromConfig(editing.name, editing.config),
  );
  const [busy, setBusy] = useState(false);
  const problem = mcpServerDraftProblem(draft, takenNames);
  const variableLabel = draft.kind === "stdio" ? gt`Environment variables` : gt`Headers`;

  const submit = () => {
    if (problem !== undefined || busy) return;
    setBusy(true);
    updateSettings(
      { mcpServers: { [draft.name.trim()]: mcpServerConfigFromDraft(draft, editing?.config) } },
      { onSaved: onClose, onFailed: () => setBusy(false) },
    );
  };
  const setProvider = (driver: AgentLibraryDriver, on: boolean) =>
    setDraft({
      ...draft,
      disabledProviders: on
        ? draft.disabledProviders.filter((candidate) => candidate !== driver)
        : [...draft.disabledProviders, driver],
    });

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {editing === undefined ? gt`Add an MCP server` : gt`Edit ${{ name: editing.name }}`}
          </DialogTitle>
          <DialogDescription>
            <T>
              T3 Code adds it to the agent sessions it starts. Secret values go to the secret store,
              never into settings.json.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id="mcp-server-form"
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="mcp-server-name">
                <T>Name</T>
              </Label>
              <Input
                id="mcp-server-name"
                value={draft.name}
                disabled={editing !== undefined || busy}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                placeholder="github"
                autoComplete="off"
              />
              <ProblemHint problem={problem} for={["name", "taken"]} />
            </div>
            <ToggleGroup
              aria-label={gt`How the server runs`}
              variant="segmented"
              value={[draft.kind]}
              onValueChange={(next) => {
                const kind = next[0];
                if (kind === "stdio" || kind === "http") setDraft({ ...draft, kind });
              }}
            >
              <Toggle value="stdio">
                <T>Command</T>
              </Toggle>
              <Toggle value="http">
                <T>URL</T>
              </Toggle>
            </ToggleGroup>
            {draft.kind === "stdio" ? (
              <>
                <div className="grid gap-1.5">
                  <Label htmlFor="mcp-server-command">
                    <T>Command</T>
                  </Label>
                  <Input
                    id="mcp-server-command"
                    value={draft.command}
                    disabled={busy}
                    onChange={(event) => setDraft({ ...draft, command: event.target.value })}
                    placeholder="npx"
                    autoComplete="off"
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="mcp-server-args">
                    <T>Arguments, one per line</T>
                  </Label>
                  <Textarea
                    id="mcp-server-args"
                    value={draft.args}
                    disabled={busy}
                    rows={3}
                    onChange={(event) => setDraft({ ...draft, args: event.target.value })}
                    placeholder={"-y\n@playwright/mcp@latest"}
                  />
                </div>
              </>
            ) : (
              <div className="grid gap-1.5">
                <Label htmlFor="mcp-server-url">
                  <T>URL</T>
                </Label>
                <Input
                  id="mcp-server-url"
                  value={draft.url}
                  disabled={busy}
                  onChange={(event) => setDraft({ ...draft, url: event.target.value })}
                  placeholder="https://example.com/mcp"
                  autoComplete="off"
                />
                <ProblemHint problem={problem} for={["url"]} />
              </div>
            )}
            <fieldset className="grid gap-2">
              <legend className="mb-1.5 text-sm font-medium">{variableLabel}</legend>
              {draft.variables.map((variable, index) => {
                const update = (next: Partial<McpServerDraft["variables"][number]>) =>
                  setDraft({
                    ...draft,
                    variables: draft.variables.map((candidate, at) =>
                      at === index ? { ...candidate, ...next } : candidate,
                    ),
                  });
                const saved = variable.savedAs !== undefined && variable.value.length === 0;
                return (
                  <div key={variable.key} className="flex items-center gap-2">
                    <Input
                      className="w-40 shrink-0"
                      value={variable.name}
                      disabled={busy}
                      onChange={(event) => update({ name: event.target.value })}
                      placeholder={VARIABLE_NAME_EXAMPLES[draft.kind]}
                      aria-label={gt`Name`}
                      autoComplete="off"
                    />
                    <Input
                      className="min-w-0 flex-1"
                      type={variable.sensitive ? "password" : "text"}
                      value={variable.value}
                      disabled={busy}
                      onChange={(event) => update({ value: event.target.value })}
                      placeholder={
                        saved
                          ? gt`Saved; type to replace`
                          : gt`Value, or ${{ reference: "${NAME}" }}`
                      }
                      aria-label={gt`Value`}
                      autoComplete="off"
                    />
                    <Label className="shrink-0">
                      <Checkbox
                        checked={variable.sensitive}
                        disabled={busy || saved}
                        onCheckedChange={(sensitive) => update({ sensitive })}
                      />
                      <T>Secret</T>
                    </Label>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={busy}
                      aria-label={gt`Remove ${{ name: variable.name || variableLabel }}`}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          variables: draft.variables.filter((_, at) => at !== index),
                        })
                      }
                    >
                      <XIcon />
                    </Button>
                  </div>
                );
              })}
              <ProblemHint problem={problem} for={["variable"]} />
              <div>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    setDraft({ ...draft, variables: [...draft.variables, newMcpVariableDraft()] })
                  }
                >
                  <PlusIcon />
                  {draft.kind === "stdio" ? <T>Add variable</T> : <T>Add header</T>}
                </Button>
              </div>
            </fieldset>
            <fieldset className="grid gap-2">
              <legend className="mb-1.5 text-sm font-medium">
                <T>Providers</T>
              </legend>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {AGENT_LIBRARY_DRIVERS.map((driver) => (
                  <Label key={driver}>
                    <Checkbox
                      checked={!draft.disabledProviders.includes(driver)}
                      disabled={busy}
                      onCheckedChange={(on) => setProvider(driver, on)}
                    />
                    <DriverLogo driver={driver} />
                    {DRIVER_NAMES[driver]}
                  </Label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                <T>Other providers always get it.</T>
              </p>
            </fieldset>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form="mcp-server-form" disabled={problem !== undefined || busy}>
            <T>Save server</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ProblemHint({
  problem,
  for: shown,
}: {
  readonly problem: McpServerDraftProblem | undefined;
  readonly for: ReadonlyArray<McpServerDraftProblem>;
}) {
  if (problem === undefined || !shown.includes(problem)) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {problem === "name" ? (
        <T>Lowercase letters, digits, - and _, starting with a letter.</T>
      ) : problem === "taken" ? (
        <T>A server already has this name.</T>
      ) : problem === "url" ? (
        <T>Starts with https:// or http://.</T>
      ) : (
        <T>Each needs a name, and no two can share one.</T>
      )}
    </p>
  );
}
