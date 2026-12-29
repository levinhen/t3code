import { MAX_KEEP_AWAKE_WINDOWS, type KeepAwakeWindow } from "@t3tools/contracts/keepAwakeSchedule";
import { T, useGT, Var } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";

import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useScopedSettingsWriteAllowed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;
const NEW_WINDOW: KeepAwakeWindow = { start: "09:00", end: "18:00" };

export function KeepAwakeScheduleRow() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const schedule = useScopedSettings((settings) => settings.keepAwakeSchedule);
  const mixed = useScopedSettingsMixed(["keepAwakeSchedule"]);
  const writeAllowed = useScopedSettingsWriteAllowed();
  const updateSettings = useUpdateScopedSettings();
  const save = (keepAwakeSchedule: ReadonlyArray<KeepAwakeWindow>) =>
    updateSettings({ keepAwakeSchedule });
  const edit = (index: number, edge: keyof KeepAwakeWindow) => (time: string) => {
    if (!TIME_OF_DAY.test(time)) return;
    save(schedule.map((window, at) => (at === index ? { ...window, [edge]: time } : window)));
  };

  return (
    <SettingsRow
      serverScoped
      settingKeys={["keepAwakeSchedule"]}
      {...setting("keep-awake-schedule")}
      description={gt`Keep the computer awake during these hours every day, even with no agents working, so it stays reachable remotely. Times follow the computer's own clock. Closing a laptop lid still puts it to sleep, and a computer that is already asleep does not wake up for a window.`}
      resetAction={
        mixed || schedule.length > 0 ? (
          <SettingResetButton
            ariaLabel={gt`Reset keep awake on a schedule to default`}
            onClick={() => save([])}
          />
        ) : null
      }
    >
      <div className="flex flex-col gap-1.5 pt-3 pb-2">
        {schedule.map((window, index) => (
          <div
            // oxlint-disable-next-line react/no-array-index-key -- windows have no identity beyond their position
            key={index}
            role="group"
            aria-label={gt`Time range ${{ number: index + 1 }}`}
            className="flex flex-wrap items-center gap-2"
          >
            <DraftInput
              nativeInput
              size="sm"
              type="time"
              className="w-32"
              aria-label={gt`Start time`}
              disabled={!writeAllowed}
              value={window.start}
              onCommit={edit(index, "start")}
            />
            <span className="text-xs text-muted-foreground">–</span>
            <DraftInput
              nativeInput
              size="sm"
              type="time"
              className="w-32"
              aria-label={gt`End time`}
              disabled={!writeAllowed}
              value={window.end}
              onCommit={edit(index, "end")}
            />
            <span className="text-xs text-muted-foreground">
              {window.start === window.end
                ? gt`All day`
                : window.end < window.start
                  ? gt`Ends the next day`
                  : null}
            </span>
            <Button
              variant="ghost-muted"
              size="icon-sm"
              className="ml-auto"
              aria-label={gt`Remove time range ${{ number: index + 1 }}`}
              disabled={!writeAllowed}
              onClick={() => save(schedule.filter((_, at) => at !== index))}
            >
              <XIcon />
            </Button>
          </div>
        ))}
        <div>
          <Button
            variant="ghost-muted"
            size="compact"
            disabled={!writeAllowed || schedule.length >= MAX_KEEP_AWAKE_WINDOWS}
            onClick={() => save([...schedule, NEW_WINDOW])}
          >
            <PlusIcon />
            <T>Add time range</T>
          </Button>
          {schedule.length >= MAX_KEEP_AWAKE_WINDOWS ? (
            <span className="ps-2 text-xs text-muted-foreground">
              <T>
                Up to <Var>{MAX_KEEP_AWAKE_WINDOWS}</Var> time ranges
              </T>
            </span>
          ) : null}
        </div>
      </div>
    </SettingsRow>
  );
}
