import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import { isMacPlatform } from "../../lib/utils";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/** Key gestures that can't be rebound, each with a device switch. */
export function KeyGestureSettings() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const swapEnabled = useScopedSettings((settings) => settings.defaultModelSwapEnabled);
  const stopEnabled = useScopedSettings((settings) => settings.doubleEscapeStopEnabled);
  const updateSettings = useUpdateScopedSettings();
  const nextTapEnabled = useScopedSettings((settings) => settings.nextNeedsYouTapEnabled);
  const isMac = isMacPlatform(navigator.platform);
  const modifierLabel = isMac ? "⌘" : "Ctrl";
  const swapSetting = setting("default-model-swap");
  const stopSetting = setting("double-escape-stop");
  const nextTapSetting = setting("next-needs-you-tap");
  return (
    <SettingsSection title={gt`Key gestures`} hideTitle>
      <SettingsRow
        {...swapSetting}
        devicePreference
        description={gt`Double-tap left ${{ modifierLabel }} in a chat to switch between the project's default model and the global default. Neither default changes.`}
        resetAction={
          swapEnabled !== DEFAULT_UNIFIED_SETTINGS.defaultModelSwapEnabled ? (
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
            checked={swapEnabled}
            onCheckedChange={(checked) =>
              updateSettings({ defaultModelSwapEnabled: Boolean(checked) })
            }
            aria-label={swapSetting.title}
          />
        }
      />
      <SettingsRow
        {...stopSetting}
        devicePreference
        description={gt`Press Esc twice quickly in a chat to stop the running turn. Esc pressed in a menu, dialog, editor, or the terminal doesn't count.`}
        resetAction={
          stopEnabled !== DEFAULT_UNIFIED_SETTINGS.doubleEscapeStopEnabled ? (
            <SettingResetButton
              ariaLabel={gt`Reset double Esc stop to default`}
              onClick={() =>
                updateSettings({
                  doubleEscapeStopEnabled: DEFAULT_UNIFIED_SETTINGS.doubleEscapeStopEnabled,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={stopEnabled}
            onCheckedChange={(checked) =>
              updateSettings({ doubleEscapeStopEnabled: Boolean(checked) })
            }
            aria-label={stopSetting.title}
          />
        }
      />
      {isMac ? (
        <SettingsRow
          {...nextTapSetting}
          devicePreference
          description={gt`Press ⌘ and ⇧ together and let go to open the next thread that needs you. Pressing another key with them doesn't count.`}
          resetAction={
            nextTapEnabled !== DEFAULT_UNIFIED_SETTINGS.nextNeedsYouTapEnabled ? (
              <SettingResetButton
                ariaLabel={gt`Reset Command+Shift for next thread to default`}
                onClick={() =>
                  updateSettings({
                    nextNeedsYouTapEnabled: DEFAULT_UNIFIED_SETTINGS.nextNeedsYouTapEnabled,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={nextTapEnabled}
              onCheckedChange={(checked) =>
                updateSettings({ nextNeedsYouTapEnabled: Boolean(checked) })
              }
              aria-label={nextTapSetting.title}
            />
          }
        />
      ) : null}
    </SettingsSection>
  );
}
