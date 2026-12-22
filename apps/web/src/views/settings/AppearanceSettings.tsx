import { AppearancePanel, useAppearance, useSidebar } from '@studio-pulse/ui';

import { APPEARANCE_KEY, SIDEBAR_KEY } from '../../lib/preferences';

export function AppearanceSettings() {
  const [appearance, change] = useAppearance(APPEARANCE_KEY);
  const { collapsed, sliding, toggle } = useSidebar(SIDEBAR_KEY, { drawer: true });
  return (
    <AppearancePanel
      theme={appearance.theme}
      onThemeChange={(theme) => change({ theme })}
      appearance={appearance}
      onChange={change}
      sidebar={sliding ? undefined : { collapsed, onChange: (next) => { if (next !== collapsed) toggle(); } }}
      scope="Kept in this browser. Other browsers and the desktop app have their own."
    />
  );
}
