import { useAtomValue } from "@effect/atom-react";
import { agentLibraryFailureMessage } from "@t3tools/client-runtime/state/agent-library";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { AgentLibraryPlugin, AgentLibraryPluginProvider } from "@t3tools/contracts/agentLibrary";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { Fragment } from "react";

import { agentLibraryEnvironment } from "../../state/agentLibrary";
import { useEnvironmentQuery } from "../../state/query";
import { recordBehavior } from "../../state/behaviorLog";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { DRIVER_NAMES, DriverLogo } from "./agentLibraryDrivers";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { SettingsRow } from "./settingsLayout";

/** Plugin skills, keyed `driver:name`, which the plugin rows already show. */
export function usePluginSkillKeys(environmentId: EnvironmentId): ReadonlySet<string> {
  const query = useEnvironmentQuery(agentLibraryEnvironment.plugins({ environmentId, input: {} }));
  return new Set(
    (query.data?.providers ?? []).flatMap((provider) =>
      provider.plugins.flatMap((plugin) =>
        plugin.skills.map((skill) => `${provider.driver}:${skill}`),
      ),
    ),
  );
}

export function PluginsSection({
  environmentId,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canChange = useAtomValue(
    agentLibraryEnvironment.setPluginEnabled.permissionAtom(environmentId),
  );
  const query = useEnvironmentQuery(agentLibraryEnvironment.plugins({ environmentId, input: {} }));
  const data = query.data;
  const editable = canChange && !readOnly;
  const count =
    data?.providers.reduce((total, provider) => total + provider.plugins.length, 0) ?? 0;

  return (
    <FoldedSettingsSection
      id="agent-library-plugins"
      headerPlacement="outside"
      title={data === null ? gt`Plugins` : gt`Plugins (${{ count }})`}
      control={
        <Button size="xs" variant="ghost" onClick={query.refresh} disabled={query.isPending}>
          <T>Refresh</T>
        </Button>
      }
    >
      <SettingsRow
        title={<T>Each provider installs and updates its own plugins</T>}
        description={
          <T>
            A switch here changes that provider's own setting, so it also holds outside T3 Code. New
            sessions pick it up.
          </T>
        }
      />
      {data === null ? (
        <SettingsRow
          title={query.error !== null ? gt`Could not load plugins` : gt`Loading plugins…`}
          description={
            query.error !== null ? agentLibraryFailureMessage(query.failure, messages) : undefined
          }
        />
      ) : data.providers.length === 0 ? (
        <SettingsRow title={<T>No provider has plugins installed.</T>} />
      ) : (
        data.providers.map((provider) => (
          <Fragment key={provider.driver}>
            <ProviderRow provider={provider} />
            {provider.plugins.map((plugin) => (
              <PluginRow
                key={plugin.id}
                environmentId={environmentId}
                provider={provider}
                plugin={plugin}
                editable={editable && provider.state === "ok"}
              />
            ))}
          </Fragment>
        ))
      )}
    </FoldedSettingsSection>
  );
}

function ProviderRow({ provider }: { readonly provider: AgentLibraryPluginProvider }) {
  const name = DRIVER_NAMES[provider.driver];
  return (
    <SettingsRow
      title={
        <span className="flex items-center gap-2">
          <DriverLogo driver={provider.driver} />
          {name}
        </span>
      }
      description={
        <>
          <span className="font-mono wrap-anywhere">{provider.path}</span>
          {provider.state === "unreadable" ? (
            <span className="block text-destructive-foreground">
              {provider.driver === "codex" ? (
                <T>Codex didn't list its plugins. Check that it's signed in, then refresh.</T>
              ) : (
                <T>T3 Code can't read this file.</T>
              )}
            </span>
          ) : null}
          {provider.driver === "antigravity" ? (
            <span className="block">
              <T>
                These reach the Antigravity app and agy. Antigravity sessions T3 Code starts use
                their own profile, which doesn't load them.
              </T>
            </span>
          ) : null}
        </>
      }
    />
  );
}

function PluginRow({
  environmentId,
  provider,
  plugin,
  editable,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: AgentLibraryPluginProvider;
  readonly plugin: AgentLibraryPlugin;
  readonly editable: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const setPluginEnabled = useAtomCommand(agentLibraryEnvironment.setPluginEnabled, {
    reportFailure: false,
  });
  const setEnabled = async (enabled: boolean) => {
    const result = await setPluginEnabled({
      environmentId,
      input: { driver: provider.driver, id: plugin.id, enabled },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: enabled
          ? gt`Could not switch on ${{ plugin: plugin.name }}`
          : gt`Could not switch off ${{ plugin: plugin.name }}`,
        description: agentLibraryFailureMessage(squashAtomCommandFailure(result), messages),
      });
      return;
    }
    recordBehavior("skills_mcp_page.action", {
      environmentId,
      data: { action: "toggle_plugin", enabled },
    });
  };
  const details = [plugin.id, plugin.version].filter((part) => part !== undefined).join(" · ");

  return (
    <SettingsRow
      className="ps-9 sm:ps-10"
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate">{plugin.name}</span>
          {plugin.origin === "builtIn" ? (
            <Badge size="sm" variant="secondary">
              <T context="a plugin that ships with the agent">Built-in</T>
            </Badge>
          ) : plugin.origin === "official" ? (
            <Badge size="sm" variant="info">
              <T context="a plugin made by the agent's own vendor">Official</T>
            </Badge>
          ) : null}
        </span>
      }
      description={
        <>
          {plugin.description === undefined ? null : (
            <span className="line-clamp-2">{plugin.description}</span>
          )}
          <span className="block font-mono text-xs wrap-anywhere">{details}</span>
          {plugin.skills.length > 0 ? (
            <span className="block">{gt`Skills: ${{ skills: plugin.skills.join(", ") }}`}</span>
          ) : null}
        </>
      }
      control={
        <Switch
          checked={plugin.enabled}
          disabled={!editable}
          onCheckedChange={(checked) => void setEnabled(checked)}
          aria-label={gt`Let ${{ provider: DRIVER_NAMES[provider.driver] }} load ${{ plugin: plugin.name }}`}
        />
      }
    />
  );
}
