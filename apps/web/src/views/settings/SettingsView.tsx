import { Tabs } from '@studio-pulse/ui';

import { useWorkspace } from '../../app/workspace';
import { PageHeader } from '../../components/common';
import { SETTINGS_TABS, SETTINGS_TAB_LABEL } from '../../lib/router';
import type { SettingsTab } from '../../lib/router';
import { AppearanceSettings } from './AppearanceSettings';
import { ExportSettings } from './ExportSettings';
import { IntegrationsSettings } from './integrations/IntegrationsSettings';
import { ProfileSettings } from './ProfileSettings';
import { SecuritySettings } from './SecuritySettings';
import { WorkspaceSettings } from './WorkspaceSettings';

const items = SETTINGS_TABS.map((tab) => ({ value: tab, label: SETTINGS_TAB_LABEL[tab] }));

export function SettingsView({ tab }: { tab: SettingsTab }) {
  const { nav } = useWorkspace();
  return (
    <div className="web-page">
      <PageHeader title="Settings" />
      <Tabs label="Settings sections" items={items} value={tab} onValueChange={(next) => nav.navigate({ name: 'settings', tab: next })}
        className="web-settings-tabs" panelClassName="web-settings">
        {tab === 'profile' ? <ProfileSettings /> : null}
        {tab === 'workspace' ? <WorkspaceSettings /> : null}
        {tab === 'integrations' ? <IntegrationsSettings /> : null}
        {tab === 'appearance' ? <AppearanceSettings /> : null}
        {tab === 'export' ? <ExportSettings /> : null}
        {tab === 'security' ? <SecuritySettings /> : null}
      </Tabs>
    </div>
  );
}
