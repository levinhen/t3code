import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import { isMacPlatform } from "../../lib/utils";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function DefaultModelSwapSetting() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const enabled = useScopedSettings((settings) => settings.defaultModelSwapEnabled);
  const updateSettings = useUpdateScopedSettings();
  const modifierLabel = isMacPlatform(navigator.platform) ? "⌘" : "Ctrl";
  const swapSetting = setting("default-model-swap");
  return (
    <SettingsSection title={swapSetting.title} hideTitle>
      <SettingsRow
        {...swapSetting}
        devicePreference
        description={gt`Double-tap left ${{ modifierLabel }} in a chat to switch between the project's default model and the global default. Neither default changes.`}
        resetAction={
          enabled !== DEFAULT_UNIFIED_SETTINGS.defaultModelSwapEnabled ? (
            <SettingResetButton
              ariaLabel={gt`Reset default model swap to default`}
              onClick={() =>
                updateSettings({
                  defaultModelSwapEnabled: DEFAULT_UNIFIED_SETTINGS.defaultModelSwapEnabled,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={enabled}
            onCheckedChange={(checked) =>
              updateSettings({ defaultModelSwapEnabled: Boolean(checked) })
            }
            aria-label={swapSetting.title}
          />
        }
      />
    </SettingsSection>
  );
}
