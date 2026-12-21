import { T, useGT } from "gt-react";

import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function StatusBadgeSetting() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const enabled = useScopedSettings((settings) => settings.statusBadgeEnabled);
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...searchableSetting("status-badge")}
      description={
        <T>
          Show how many threads need you or just finished on the app icon, even with notifications
          off. Replaces the unread notification count.
        </T>
      }
      control={
        <Switch
          checked={enabled}
          onCheckedChange={(checked) => updateSettings({ statusBadgeEnabled: checked })}
          aria-label={gt`App icon badge`}
        />
      }
    />
  );
}
