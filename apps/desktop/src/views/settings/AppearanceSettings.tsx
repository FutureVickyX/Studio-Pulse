import type { Settings } from '@studio-pulse/shared-types';
import { AppearancePanel, useAppearance, useSidebar } from '@studio-pulse/ui';
import { InlineError } from '../../components/common';
import { APPEARANCE_KEY, SIDEBAR_KEY } from '../../lib/preferences';
import { useSettingsPatcher } from './shared';

/** The theme is a native setting, so the window frame can follow it. The rest is kept by this window. */
export function AppearanceSettings({ settings }: { settings: Settings }) {
  const patcher = useSettingsPatcher();
  const [appearance, change] = useAppearance(APPEARANCE_KEY);
  const { collapsed, toggle } = useSidebar(SIDEBAR_KEY);

  return (
    <AppearancePanel
      theme={settings.general.theme}
      onThemeChange={(theme) => void patcher.apply('theme', { general: { theme } })}
      themePending={patcher.isPending('theme')}
      themeError={<InlineError error={patcher.errorFor('theme')} />}
      appearance={appearance}
      onChange={change}
      sidebar={{ collapsed, onChange: (next) => { if (next !== collapsed) toggle(); } }}
      scope="Kept on this device. The theme and contrast also apply to the compact tracker."
    />
  );
}
