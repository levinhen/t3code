import { useAtomValue } from "@effect/atom-react";
import {
  agentLibraryFailureMessage,
  agentLibrarySkillReach,
  agentLibraryUnlinkedCount,
} from "@t3tools/client-runtime/state/agent-library";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AGENT_LIBRARY_DRIVERS,
  type AgentLibraryDriver,
  type AgentLibraryExtraSkill,
  type AgentLibraryInstructionsTarget,
  type AgentLibrarySkill,
  type AgentLibrarySkills,
  type EnvironmentId,
  ProviderDriverKind,
} from "@t3tools/contracts";
import { isSkillDisabled } from "@t3tools/shared/agentTools";
import { T, useGT, useMessages, Var } from "gt-react";
import { FolderInputIcon, LinkIcon, MoreHorizontalIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { agentLibraryEnvironment } from "../../state/agentLibrary";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { providerTextColor } from "../chat/ProviderInstanceIcon";
import { AntigravityIcon, ClaudeAI, CursorIcon, type Icon, OpenAI } from "../Icons";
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
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

// Product names; never translated. Cursor is named for the folders it reads, not T3's provider.
const DRIVER_NAMES: Readonly<Record<AgentLibraryDriver, string>> = {
  claudeAgent: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  antigravity: "Antigravity",
};

const DRIVER_ICONS: Readonly<Record<AgentLibraryDriver, Icon>> = {
  claudeAgent: ClaudeAI,
  codex: OpenAI,
  cursor: CursorIcon,
  antigravity: AntigravityIcon,
};

function DriverLogo({
  driver,
  muted = false,
}: {
  readonly driver: AgentLibraryDriver;
  readonly muted?: boolean;
}) {
  const Logo = DRIVER_ICONS[driver];
  const color = providerTextColor(ProviderDriverKind.make(driver));
  return (
    <Logo
      aria-hidden
      style={color.style}
      className={cn("size-3.5", color.className, muted && "opacity-25 grayscale")}
    />
  );
}

export function AgentLibrarySettingsPanel() {
  const setting = useSearchableSetting();
  const { scope, environment } = useSettingsScope();
  const connected = environment?.connection.phase === "connected";
  const projectScoped = scope.kind === "project" || scope.kind === "checkout";
  if (!connected) {
    return (
      <SettingsPageContainer>
        <SettingsSection {...setting("agent-library-skills")}>
          <SettingsRow title={<T>Connect an environment to manage the skills its agents use.</T>} />
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  if (environment.serverConfig !== null && environment.serverConfig.agentLibrary !== true) {
    return (
      <SettingsPageContainer>
        <SettingsSection {...setting("agent-library-skills")}>
          <SettingsRow
            title={
              <T>
                Update T3 Code on <Var>{environment.label}</Var> to manage its skills here.
              </T>
            }
          />
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <SettingsPageContainer>
      <SkillLibrary
        key={environment.environmentId}
        environmentId={environment.environmentId}
        readOnly={projectScoped}
      />
      <SharedInstructions
        key={`instructions:${environment.environmentId}`}
        environmentId={environment.environmentId}
        readOnly={projectScoped}
      />
    </SettingsPageContainer>
  );
}

function SkillLibrary({
  environmentId,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const canManage = useAtomValue(agentLibraryEnvironment.linkSkills.permissionAtom(environmentId));
  const query = useEnvironmentQuery(agentLibraryEnvironment.skills({ environmentId, input: {} }));
  const link = useAtomCommand(agentLibraryEnvironment.linkSkills, { reportFailure: false });
  const editable = canManage && !readOnly;
  const data = query.data;

  if (data === null) {
    return (
      <SettingsSection {...setting("agent-library-skills")}>
        {query.error !== null ? (
          <SettingsRow
            title={gt`Could not load skills`}
            description={agentLibraryFailureMessage(query.failure, messages)}
            control={
              <Button size="xs" variant="outline" onClick={query.refresh}>
                <T>Retry</T>
              </Button>
            }
          />
        ) : (
          <div className="grid gap-3 px-4 py-3">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-8 w-full" />
          </div>
        )}
      </SettingsSection>
    );
  }

  const library = data.skills.filter((skill) => skill.libraryPath !== undefined);
  const providerOnly = data.skills.filter((skill) => skill.libraryPath === undefined);
  const unlinked = agentLibraryUnlinkedCount(library);
  const linkAll = async () => {
    const result = await link({ environmentId, input: {} });
    if (result._tag === "Failure") {
      reportFailure(gt`Could not link the library`, squashAtomCommandFailure(result), messages);
    }
  };

  return (
    <>
      <SettingsSection
        {...setting("agent-library-skills")}
        headerAction={
          <Button size="xs" variant="ghost" onClick={query.refresh} disabled={query.isPending}>
            <T>Refresh</T>
          </Button>
        }
      >
        <SettingsRow
          title={<span className="font-mono text-sm wrap-anywhere">{data.libraryPath}</span>}
          description={
            <T>
              Codex and Cursor read this folder; Claude and Antigravity get a link to each skill.
              The switch hides a skill from agents in T3 Code (Claude and Codex only).
            </T>
          }
          control={
            editable && unlinked > 0 ? (
              <Button size="xs" variant="outline" onClick={() => void linkAll()}>
                <LinkIcon />
                <T>
                  Link <Var>{unlinked}</Var> to Claude and Antigravity
                </T>
              </Button>
            ) : null
          }
        />
        {library.length === 0 ? (
          <SettingsRow
            title={gt`The library is empty.`}
            description={gt`Move a skill in from a provider below, or put a skill folder in the library yourself.`}
          />
        ) : (
          library.map((skill) => (
            <SkillRow
              key={skill.directory}
              environmentId={environmentId}
              skill={skill}
              installed={data.installed}
              editable={editable}
            />
          ))
        )}
      </SettingsSection>
      {providerOnly.length > 0 ? (
        <SettingsSection {...setting("agent-library-provider-skills")}>
          <SettingsRow
            title={gt`These live in a provider's own skills folder.`}
            description={gt`Move one into the library to give it to every provider.`}
          />
          {providerOnly.map((skill) => (
            <SkillRow
              key={skill.directory}
              environmentId={environmentId}
              skill={skill}
              installed={data.installed}
              editable={editable}
            />
          ))}
        </SettingsSection>
      ) : null}
      {data.extras.length > 0 ? <ExtraSkills extras={data.extras} /> : null}
    </>
  );
}

function reportFailure(title: string, failure: unknown, messages: ReturnType<typeof useMessages>) {
  toastManager.add({
    type: "error",
    title,
    description: agentLibraryFailureMessage(failure, messages),
  });
}

function SkillRow({
  environmentId,
  skill,
  installed,
  editable,
}: {
  readonly environmentId: EnvironmentId;
  readonly skill: AgentLibrarySkill;
  readonly installed: AgentLibrarySkills["installed"];
  readonly editable: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const disabledSkills = useEnvironmentSettings(
    environmentId,
    (settings) => settings.disabledSkills,
  );
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const collect = useAtomCommand(agentLibraryEnvironment.collectSkill, { reportFailure: false });
  const [removing, setRemoving] = useState(false);
  const enabled = !isSkillDisabled(disabledSkills, skill.name);
  const setEnabled = (next: boolean) => {
    const lowered = skill.name.toLowerCase();
    updateSettings({
      disabledSkills: next
        ? disabledSkills.filter((name) => name.toLowerCase() !== lowered)
        : [...disabledSkills, skill.name],
    });
  };
  const collectFrom = async (driver: AgentLibraryDriver) => {
    const result = await collect({
      environmentId,
      input: { driver, directory: skill.directory },
    });
    if (result._tag === "Failure") {
      reportFailure(
        gt`Could not move ${{ skill: skill.name }} into the library`,
        squashAtomCommandFailure(result),
        messages,
      );
    }
  };
  const inLibrary = skill.libraryPath !== undefined;
  const hasActions = editable && (inLibrary || skill.folders.length > 0);

  return (
    <SettingsRow
      title={<span className="font-mono text-sm wrap-anywhere">{skill.name}</span>}
      description={
        skill.description === undefined ? undefined : (
          <span className="line-clamp-2">{skill.description}</span>
        )
      }
      control={
        <div className="flex items-center gap-3">
          <SkillReach skill={skill} installed={installed} />
          <Switch
            checked={enabled}
            disabled={!editable}
            aria-label={gt`Let agents use ${{ skill: skill.name }}`}
            onCheckedChange={setEnabled}
          />
          {hasActions ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={gt`Actions for ${{ skill: skill.name }}`}
                  />
                }
              >
                <MoreHorizontalIcon className="size-4" />
              </MenuTrigger>
              <MenuPopup align="end">
                {inLibrary
                  ? null
                  : skill.folders.map((folder) => (
                      <MenuItem key={folder.path} onClick={() => void collectFrom(folder.driver)}>
                        <FolderInputIcon />
                        <T>
                          Move into the library from <Var>{DRIVER_NAMES[folder.driver]}</Var>
                        </T>
                      </MenuItem>
                    ))}
                {inLibrary ? (
                  <>
                    {skill.folders.length > 0 ? <MenuSeparator /> : null}
                    <MenuItem onClick={() => setRemoving(true)}>
                      <Trash2Icon />
                      <T>Remove from the library</T>
                    </MenuItem>
                  </>
                ) : null}
              </MenuPopup>
            </Menu>
          ) : null}
          {removing ? (
            <RemoveSkillDialog
              environmentId={environmentId}
              skill={skill}
              onClose={() => setRemoving(false)}
            />
          ) : null}
        </div>
      }
    />
  );
}

/** One logo per provider, lit when that provider's agents can load the skill. */
function SkillReach({
  skill,
  installed,
}: {
  readonly skill: AgentLibrarySkill;
  readonly installed: AgentLibrarySkills["installed"];
}) {
  const gt = useGT();
  return (
    <div className="flex items-center gap-1.5">
      {AGENT_LIBRARY_DRIVERS.map((driver) => {
        const provider = DRIVER_NAMES[driver];
        const reach = agentLibrarySkillReach(skill, driver);
        const reached = reach !== undefined && reach.link === undefined;
        const label = !installed.includes(driver)
          ? gt`${{ provider }} isn't set up on this machine.`
          : reach === undefined
            ? gt`${{ provider }} doesn't have this skill.`
            : reach.link === "missing"
              ? gt`Not linked into ${{ provider }}'s skills folder yet.`
              : reach.link === "blocked"
                ? gt`Something else named ${{ name: skill.directory }} is in ${{ provider }}'s skills folder.`
                : reach.via === "library"
                  ? gt`${{ provider }} reads it from the library.`
                  : gt`${{ provider }} reads it from ${{ path: reach.path }}`;
        return (
          <SharedTooltipTrigger
            key={driver}
            label={label}
            render={
              <span
                tabIndex={0}
                aria-label={label}
                className="relative inline-flex rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              />
            }
          >
            <DriverLogo driver={driver} muted={!reached} />
            {reach?.link !== undefined ? (
              <span
                aria-hidden
                className="absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-warning"
              />
            ) : null}
          </SharedTooltipTrigger>
        );
      })}
    </div>
  );
}

function RemoveSkillDialog({
  environmentId,
  skill,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly skill: AgentLibrarySkill;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const remove = useAtomCommand(agentLibraryEnvironment.removeSkill, { reportFailure: false });
  const confirm = async () => {
    onClose();
    const result = await remove({ environmentId, input: { directory: skill.directory } });
    if (result._tag === "Failure") {
      reportFailure(
        gt`Could not remove ${{ skill: skill.name }}`,
        squashAtomCommandFailure(result),
        messages,
      );
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Removed ${{ skill: skill.name }}`,
      description: gt`Moved to ${{ path: result.value.trashPath }}. Move it back to restore it.`,
    });
  };
  return (
    <AlertDialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>
              Remove <Var>{skill.name}</Var> from the library?
            </T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            <T>
              No provider will see it anymore. The folder moves to T3 Code's trash, and its links in
              Claude's and Antigravity's skills folders are removed.
            </T>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button variant="destructive" onClick={() => void confirm()}>
            <T>Remove skill</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

function ExtraSkills({ extras }: { readonly extras: ReadonlyArray<AgentLibraryExtraSkill> }) {
  const gt = useGT();
  return (
    <FoldedSettingsSection
      id="agent-library-extra-skills"
      headerPlacement="outside"
      title={gt`Plugin and built-in skills (${{ count: extras.length }})`}
    >
      {extras.map((extra) => (
        <SettingsRow
          key={`${extra.driver}:${extra.name}`}
          title={<span className="font-mono text-sm wrap-anywhere">{extra.name}</span>}
          description={
            extra.description === undefined ? undefined : (
              <span className="line-clamp-2">{extra.description}</span>
            )
          }
          control={
            <SharedTooltipTrigger
              label={extra.path}
              render={
                <span
                  tabIndex={0}
                  aria-label={DRIVER_NAMES[extra.driver]}
                  className="inline-flex rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                />
              }
            >
              <DriverLogo driver={extra.driver} />
            </SharedTooltipTrigger>
          }
        />
      ))}
    </FoldedSettingsSection>
  );
}

function SharedInstructions({
  environmentId,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const canManage = useAtomValue(
    agentLibraryEnvironment.saveInstructions.permissionAtom(environmentId),
  );
  const query = useEnvironmentQuery(
    agentLibraryEnvironment.instructions({ environmentId, input: {} }),
  );
  const save = useAtomCommand(agentLibraryEnvironment.saveInstructions, { reportFailure: false });
  const sync = useAtomCommand(agentLibraryEnvironment.syncInstructions, { reportFailure: false });
  // Null until edited, so a change made outside T3 Code shows up while nothing is typed.
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const editable = canManage && !readOnly;
  const data = query.data;

  if (data === null) {
    return (
      <SettingsSection {...setting("agent-library-instructions")}>
        {query.error !== null ? (
          <SettingsRow
            title={gt`Could not load the shared instructions`}
            description={agentLibraryFailureMessage(query.failure, messages)}
            control={
              <Button size="xs" variant="outline" onClick={query.refresh}>
                <T>Retry</T>
              </Button>
            }
          />
        ) : (
          <div className="grid gap-3 px-4 py-3">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-16 w-full" />
          </div>
        )}
      </SettingsSection>
    );
  }

  const text = draft ?? data.content;
  const dirty = draft !== null && draft !== data.content;
  const stale = data.targets.filter((target) => target.state === "stale").length;
  const saveDraft = async () => {
    if (draft === null) return;
    setSaving(true);
    const result = await save({ environmentId, input: { content: draft } });
    setSaving(false);
    if (result._tag === "Failure") {
      reportFailure(
        gt`Could not save the shared instructions`,
        squashAtomCommandFailure(result),
        messages,
      );
      return;
    }
    setDraft(null);
  };
  const syncAll = async () => {
    const result = await sync({ environmentId, input: {} });
    if (result._tag === "Failure") {
      reportFailure(gt`Could not update the copies`, squashAtomCommandFailure(result), messages);
    }
  };

  return (
    <SettingsSection {...setting("agent-library-instructions")}>
      <SettingsRow
        title={<span className="font-mono text-sm wrap-anywhere">{data.path}</span>}
        description={
          <T>
            Each provider turned on below gets a copy in its own instructions file, between T3 Code
            markers; the rest of that file stays as it is. New agent sessions read it.
          </T>
        }
        control={
          editable && stale > 0 ? (
            <Button size="xs" variant="outline" onClick={() => void syncAll()}>
              <T>Update copies</T>
            </Button>
          ) : null
        }
      >
        <div className="max-w-2xl space-y-2 pb-3">
          <Textarea
            value={text}
            readOnly={!editable}
            onChange={(event) => setDraft(event.target.value)}
            rows={6}
            aria-label={gt`Shared instructions`}
            placeholder={gt`Instructions every agent should follow, such as how you like answers written.`}
          />
          {editable && dirty ? (
            <div className="flex justify-end gap-2">
              <Button size="xs" variant="ghost" onClick={() => setDraft(null)} disabled={saving}>
                <T>Discard</T>
              </Button>
              <Button size="xs" onClick={() => void saveDraft()} disabled={saving}>
                <T>Save</T>
              </Button>
            </div>
          ) : null}
        </div>
      </SettingsRow>
      {data.targets.map((target) => (
        <InstructionsTargetRow
          key={target.driver}
          environmentId={environmentId}
          target={target}
          installed={data.installed.includes(target.driver)}
          editable={editable}
        />
      ))}
    </SettingsSection>
  );
}

function InstructionsTargetRow({
  environmentId,
  target,
  installed,
  editable,
}: {
  readonly environmentId: EnvironmentId;
  readonly target: AgentLibraryInstructionsTarget;
  readonly installed: boolean;
  readonly editable: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const setTarget = useAtomCommand(agentLibraryEnvironment.setInstructionsTarget, {
    reportFailure: false,
  });
  const name = DRIVER_NAMES[target.driver];
  const setEnabled = async (enabled: boolean) => {
    const result = await setTarget({ environmentId, input: { driver: target.driver, enabled } });
    if (result._tag === "Failure") {
      reportFailure(
        enabled ? gt`Could not turn on ${{ name }}` : gt`Could not turn off ${{ name }}`,
        squashAtomCommandFailure(result),
        messages,
      );
    }
  };

  return (
    <SettingsRow
      title={
        <span className="flex items-center gap-2">
          <DriverLogo driver={target.driver} muted={!installed} />
          {name}
        </span>
      }
      description={
        installed ? (
          <>
            <span className="font-mono wrap-anywhere">{target.path}</span>
            {target.driver === "cursor" ? (
              <span className="block">
                <T>
                  Cursor has no global instructions file; this rule reaches projects inside your
                  home folder.
                </T>
              </span>
            ) : null}
          </>
        ) : (
          <T>Not set up on this machine.</T>
        )
      }
      control={
        <>
          {target.state === "stale" ? (
            <span className="text-xs text-warning-foreground">
              <T>Out of date</T>
            </span>
          ) : null}
          <Switch
            checked={target.state !== "off"}
            disabled={!editable || (!installed && target.state === "off")}
            onCheckedChange={(checked) => void setEnabled(checked)}
            aria-label={gt`Give ${{ name }} the shared instructions`}
          />
        </>
      }
    />
  );
}
