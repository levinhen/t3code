import type { ServerSettings, UnifiedSettings } from "@t3tools/contracts/settings";
import { part, plural, T, useGT } from "gt-react";
import { type ComponentProps, useState } from "react";

import type { ProviderInstanceEntry } from "../../providerInstances";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import {
  clearEffortsPatch,
  countFixedEfforts,
  effortChoices,
  effortPatch,
  fixedEffort,
  groupModelEffortRows,
  type ModelEffortRow,
} from "./modelEffortDefaults.logic";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const FILTER_THRESHOLD = 12;
const LAST_USED = "last-used";

/** The effort new threads start at, model by model. Projects cannot override it. */
export function ModelEffortDefaultsRow({
  entries,
}: {
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { targets } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const [open, setOpen] = useState(false);
  const count = countFixedEfforts(settings);

  return (
    <SettingsRow
      serverScoped
      settingKeys={["modelEffortDefaults"]}
      managedPaths={["defaultModelSelection"]}
      {...searchableSetting("model-effort-defaults")}
      description={gt`The effort each model starts new threads at. Changing effort in a thread leaves it alone.`}
      resetAction={
        targets.some((target) => countFixedEfforts(target.settings) > 0) ? (
          <SettingResetButton
            ariaLabel={gt`Reset default effort for every model`}
            tooltip={gt`Go back to the last effort used`}
            onClick={() => updateSettings(clearEffortsPatch(targets))}
          />
        ) : null
      }
      control={
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          {count === 0
            ? gt`Set by model`
            : gt`${plural(
                { count },
                { one: part`${{ count }} model set`, other: part`${{ count }} models set` },
              )}`}
        </Button>
      }
    >
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              <T>Default effort</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                New threads start at the effort you set here, in every project. Models on Last used
                start at the effort you picked most recently.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <ModelEffortList
              entries={entries}
              settings={settings}
              targets={targets}
              onChange={updateSettings}
            />
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </SettingsRow>
  );
}

export function ModelEffortList({
  entries,
  settings,
  targets,
  onChange,
}: {
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly settings: UnifiedSettings;
  /** One per environment the change applies to. */
  readonly targets: ReadonlyArray<{ readonly settings: ServerSettings }>;
  readonly onChange: (patch: ReturnType<typeof effortPatch>) => void;
}) {
  const gt = useGT();
  const [filter, setFilter] = useState("");
  const groups = groupModelEffortRows(settings, entries);
  const query = filter.trim().normalize("NFC").toLowerCase();
  const matches = (row: ModelEffortRow) =>
    [row.name, row.slug, row.entry.displayName].some((text) =>
      text.normalize("NFC").toLowerCase().includes(query),
    );
  const shown = groups
    .map((group) => ({ ...group, rows: group.rows.filter(matches) }))
    .filter((group) => group.rows.length > 0);
  const total = groups.reduce((sum, group) => sum + group.rows.length, 0);

  return (
    <div className="space-y-4">
      {total > FILTER_THRESHOLD ? (
        <Input
          dir="auto"
          size="sm"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder={gt`Filter models`}
          aria-label={gt`Filter models`}
          spellCheck={false}
        />
      ) : null}
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {total === 0 ? gt`No model here has an effort to set.` : gt`No models match.`}
        </p>
      ) : null}
      {shown.map((group) => {
        const label = group.entry?.displayName ?? gt`Favorites`;
        return (
          <section key={group.entry?.instanceId ?? "favorites"} aria-label={label}>
            <h3 className="pb-1 text-xs font-medium text-muted-foreground">{label}</h3>
            <ul>
              {group.rows.map((row) => (
                <ModelEffortItem
                  key={`${row.entry.instanceId}:${row.slug}`}
                  row={row}
                  targets={targets}
                  onChange={onChange}
                />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function ModelEffortItem({
  row,
  targets,
  onChange,
}: Pick<ComponentProps<typeof ModelEffortList>, "targets" | "onChange"> & {
  readonly row: ModelEffortRow;
}) {
  const gt = useGT();
  const { value, mixed } = fixedEffort(targets, row);
  const choices = effortChoices(row.control);
  const labelOf = (id: string) =>
    choices.find((choice) => choice.id === id)?.label ??
    (id === "true"
      ? gt({ context: "option state" })`On`
      : id === "false"
        ? gt({ context: "option state" })`Off`
        : id);

  return (
    <li className="flex min-h-9 items-center gap-2.5">
      <ProviderInstanceIcon
        driverKind={row.entry.driverKind}
        displayName={row.entry.displayName}
        accentColor={row.entry.accentColor}
        acpRegistryAgentId={row.entry.acpRegistryAgentId}
        acpRegistryIconUrl={row.entry.acpRegistryIconUrl}
        size="compact"
      />
      <span dir="auto" className="min-w-0 flex-1 truncate text-sm">
        {row.name}
      </span>
      <div className="w-36 shrink-0">
        <Select
          value={mixed ? null : (value ?? LAST_USED)}
          onValueChange={(next) => {
            if (next !== null) onChange(effortPatch(row, next === LAST_USED ? null : next));
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Default effort for ${{ model: row.name }}`}>
            <SelectValue>
              {(shown: string | null) =>
                shown === null ? (
                  gt({ context: "values differ across targets" })`Mixed`
                ) : shown === LAST_USED ? (
                  <span className="text-muted-foreground">
                    <T>Last used</T>
                  </span>
                ) : (
                  labelOf(shown)
                )
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value={LAST_USED}>
              <T>Last used</T>
            </SelectItem>
            <SelectSeparator />
            {choices.map((choice) => (
              <SelectItem key={choice.id} value={choice.id}>
                {labelOf(choice.id)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
    </li>
  );
}
