import type { Settings, ThemePreference } from '@studio-pulse/shared-types';
import { Card, Select } from '@studio-pulse/ui';
import { InlineError, SettingRow } from '../../components/common';
import { useStartupStatus } from '../../hooks/useStartupStatus';
import { LaunchAtLoginSetting, SwitchSetting, useSettingsPatcher } from './shared';

export function GeneralSettings({ settings }: { settings: Settings }) {
  const patcher = useSettingsPatcher();
  const startup = useStartupStatus();
  const general = settings.general;
  const themeError = patcher.errorFor('theme');

  return (
    <>
      <Card title="Startup and window">
        <LaunchAtLoginSetting startup={startup} />
        <SwitchSetting
          title="Start minimized"
          description="When Windows starts Studio Pulse, stay in the system tray. Tracking runs in the background."
          checked={general.startMinimized}
          pending={patcher.isPending('startMinimized')}
          error={patcher.errorFor('startMinimized')}
          onChange={(startMinimized) => void patcher.apply('startMinimized', { general: { startMinimized } })}
        />
        <SwitchSetting
          title="Launch full window on startup"
          description={
            general.startMinimized
              ? 'Not used while Start minimized is on: only the tray icon appears at sign-in.'
              : 'At sign-in, open the full window instead of the compact indicator.'
          }
          checked={general.launchFullWindowOnStartup}
          disabled={general.startMinimized}
          pending={patcher.isPending('launchFullWindowOnStartup')}
          error={patcher.errorFor('launchFullWindowOnStartup')}
          onChange={(launchFullWindowOnStartup) =>
            void patcher.apply('launchFullWindowOnStartup', { general: { launchFullWindowOnStartup } })
          }
        />
        <SwitchSetting
          title="Minimize to tray"
          description={
            general.minimizeToTray
              ? 'Closing or minimizing the window keeps Studio Pulse running in the tray, and tracking continues.'
              : 'Closing the window quits Studio Pulse, and tracking stops.'
          }
          checked={general.minimizeToTray}
          pending={patcher.isPending('minimizeToTray')}
          error={patcher.errorFor('minimizeToTray')}
          onChange={(minimizeToTray) => void patcher.apply('minimizeToTray', { general: { minimizeToTray } })}
        />
      </Card>

      <Card title="Appearance">
        <SettingRow
          title="Theme"
          description="Applies to this device and the compact tracker."
          control={({ controlId, descriptionId }) => (
            <Select<ThemePreference>
              id={controlId}
              aria-describedby={descriptionId}
              value={general.theme}
              options={[
                { value: 'dark', label: 'Dark' },
                { value: 'light', label: 'Light' },
                { value: 'system', label: 'Use system setting' },
              ]}
              disabled={patcher.isPending('theme')}
              onChange={(theme) => void patcher.apply('theme', { general: { theme } })}
            />
          )}
        >
          {themeError && <InlineError error={themeError} />}
        </SettingRow>
      </Card>
    </>
  );
}
