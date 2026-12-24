import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSummary, Settings } from '@studio-pulse/shared-types';
import { Onboarding } from '../../../apps/desktop/src/app/Onboarding';
import { AppearanceSettings } from '../../../apps/desktop/src/views/settings/AppearanceSettings';
import { ExportSettings } from '../../../apps/desktop/src/views/settings/ExportSettings';
import { GeneralSettings } from '../../../apps/desktop/src/views/settings/GeneralSettings';

const data = vi.hoisted(() => ({ summary: null as Partial<DataSummary> | null, error: null as Error | null }));
vi.mock('../../../apps/desktop/src/hooks/useDataSummary', () => ({
  useDataSummary: () => ({ ...data, loading: false, reload: async () => {} }),
}));
vi.mock('../../../apps/desktop/src/hooks/useCloud', () => ({
  useAccount: () => ({ data: undefined }),
  useCommandAction: () => ({ pending: false, error: null }),
}));
vi.mock('../../../apps/desktop/src/hooks/useLive', () => ({
  useApplications: () => ({ data: undefined }), useAppInfo: () => ({ data: { version: '9.8.7', isDevelopmentBuild: false } }),
}));
vi.mock('../../../apps/desktop/src/views/settings/shared', () => ({
  LaunchAtLoginSetting: () => null, SwitchSetting: () => null, useSettingsPatcher: () => ({ isPending: () => false, errorFor: () => null }),
}));

const recorded = { eventCount: 1204, applicationCount: 35, oldestEventAt: '2026-09-20T09:17:00Z', newestEventAt: '2026-12-22T16:02:00Z', storedFields: [] };
const settings = { general: { theme: 'light', startMinimized: true } } as Settings;
const noop = () => {};

beforeEach(() => { data.summary = recorded; data.error = null; });

describe('Settings › Export', () => {
  const page = () => renderToStaticMarkup(createElement(ExportSettings));
  const exportButton = () => /<button[^>]*class="sp-btn sp-btn--primary".*?<\/button>/s.exec(page())?.[0] ?? '';

  it('says what is in the file and that it stays here', () => {
    expect(page()).toMatch(/Intervals<.*1,204<.*From<.*2026.*To<.*2026/s);
    expect(page()).toContain('Nothing is uploaded.');
    // The summary counts every application Studio Pulse knows, not the ones in the history.
    expect(page()).not.toContain('35');
    expect(exportButton()).not.toContain('disabled');
  });

  it('offers both formats and describes the chosen one', () => {
    expect([...page().matchAll(/role="radio"[^>]*aria-checked="(\w+)"[^>]*>(?:<[^>]+>)*([^<]+)/g)].map(([, on, name]) => [name, on]))
      .toEqual([['CSV', 'true'], ['JSON', 'false']]);
    expect(page()).toContain('one row per interval');
  });

  it('with nothing recorded, is off and says why', () => {
    data.summary = { ...recorded, eventCount: 0, oldestEventAt: null, newestEventAt: null };
    expect(exportButton()).toContain('disabled=""');
    const [, reason] = /aria-describedby="([^"]+)"/.exec(exportButton()) ?? [];
    expect(page()).toContain(`<p id="${reason}">Nothing has been recorded yet, so there is nothing to export.</p>`);
  });

  it('still exports when only the summary failed', () => {
    data.summary = null;
    data.error = new Error('Database is busy.');
    expect(page()).toContain('Database is busy.');
    expect(exportButton()).not.toContain('disabled');
  });
});

describe('where settings moved', () => {
  it('General deletes history and names the version; exporting has its own page', () => {
    const html = renderToStaticMarkup(createElement(GeneralSettings, { settings, onNavigate: noop }));
    expect(html).toMatch(/Delete history.*Clear history.*Studio Pulse 9\.8\.7</s);
    // One button; what to delete is asked next.
    expect(html.match(/sp-btn--danger/g)).toHaveLength(1);
    expect(html).not.toMatch(/Export (JSON|CSV)/);
  });

  it('Appearance shows the native theme and says where its choices are kept', () => {
    const html = renderToStaticMarkup(createElement(AppearanceSettings, { settings }));
    expect(html.match(/<input[^>]*type="radio"[^>]*checked=""[^>]*>/g)).toHaveLength(1);
    expect(html).toMatch(/<input[^>]*value="light"[^>]*checked=""|<input[^>]*checked=""[^>]*value="light"/);
    expect(html).toContain('Kept on this device. The theme and contrast also apply to the compact tracker.');
    expect(html).toContain('aria-label="Sidebar"');
  });
});

describe('First run', () => {
  it('starts on the first of four numbered steps, without a way back', () => {
    const html = renderToStaticMarkup(createElement(Onboarding, { settings }));
    const steps = [...html.matchAll(/<li[^>]*data-state="(\w+)".*?<\/li>/gs)].map(([step, state]) => [step.replace(/<[^>]+>/g, ''), state]);
    expect(steps).toEqual([['1Welcome', 'current'], ['2Applications', 'todo'], ['3Startup', 'todo'], ['4Finish', 'todo']]);
    expect(html).toContain('Nothing is recorded until you finish setup.');
    expect(html).toContain('Get started');
    expect(html).not.toMatch(/Back|Start tracking/);
  });
});
