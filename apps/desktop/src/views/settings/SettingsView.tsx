import type { ReactNode } from 'react';
import type { Settings } from '@studio-pulse/shared-types';
import { SkeletonLines, Tabs } from '@studio-pulse/ui';
import { ErrorBanner, ErrorBoundary, PageHeader } from '../../components/common';
import { useSettings } from '../../hooks/useLive';
import { SETTINGS_TABS, settingsRoute } from '../../lib/routes';
import type { SettingsTab } from '../../lib/routes';
import { AppearanceSettings } from './AppearanceSettings';
import { ApplicationsSettings } from './ApplicationsSettings';
import { ExportSettings } from './ExportSettings';
import { GeneralSettings } from './GeneralSettings';
import { ProfileSettings } from './ProfileSettings';
import { TrackingSettings } from './TrackingSettings';
import { WorkspaceSettings } from './WorkspaceSettings';
import type { WorkspaceSettingsProps } from './WorkspaceSettings';

const items = SETTINGS_TABS.map(({ tab, label }) => ({ value: tab, label }));

export function SettingsView({ tab, onNavigate, ...links }: WorkspaceSettingsProps & { tab: SettingsTab }) {
  const settings = useSettings();
  const label = SETTINGS_TABS.find((item) => item.tab === tab)?.label ?? 'Settings';

  function needsSettings(render: (value: Settings) => ReactNode) {
    if (settings.data) return render(settings.data);
    if (settings.error)
      return <ErrorBanner title="Settings could not be loaded" error={settings.error} onRetry={() => void settings.reload()} />;
    return <SkeletonLines lines={6} label="Loading settings" />;
  }

  return (
    <div className="app-page app-page--settings">
      <PageHeader title={tab === 'workspace' ? 'Team' : 'Settings'} />
      <Tabs
        label="Settings sections"
        items={items}
        value={tab}
        onValueChange={(next) => onNavigate(settingsRoute(next))}
        className="app-tabs"
        panelClassName="app-settings"
      >
        <ErrorBoundary key={tab} label={`${label} settings`}>
          {tab === 'general' ? needsSettings((value) => <GeneralSettings settings={value} onNavigate={onNavigate} />) : null}
          {tab === 'appearance' ? needsSettings((value) => <AppearanceSettings settings={value} />) : null}
          {tab === 'tracking' ? needsSettings((value) => <TrackingSettings settings={value} />) : null}
          {tab === 'applications' ? <ApplicationsSettings /> : null}
          {tab === 'export' ? <ExportSettings /> : null}
          {tab === 'workspace' ? <WorkspaceSettings onNavigate={onNavigate} {...links} /> : null}
          {tab === 'profile' ? <ProfileSettings onNavigate={onNavigate} {...links} /> : null}
        </ErrorBoundary>
      </Tabs>
    </div>
  );
}
