import type { Route, Settings } from '@studio-pulse/shared-types';
import { Card } from '@studio-pulse/ui';
import { useAppInfo } from '../../hooks/useLive';
import { useStartupStatus } from '../../hooks/useStartupStatus';
import { DeleteHistory } from './DeleteHistory';
import { LaunchAtLoginSetting, SwitchSetting, useSettingsPatcher } from './shared';

export function GeneralSettings({ settings, onNavigate }: { settings: Settings; onNavigate: (route: Route) => void }) {
  const app = useAppInfo().data;
  const patcher = useSettingsPatcher();
  const startup = useStartupStatus();
  const general = settings.general;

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
      <DeleteHistory onExport={() => onNavigate('settings/export')} />
      {app ? (
        <p className="app-footnote">
          Studio Pulse {app.version}
          {app.isDevelopmentBuild ? ' (development build)' : ''}
        </p>
      ) : null}
    </>
  );
}
