import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Settings, StartupStatus } from '@studio-pulse/shared-types';
import { runningChoices } from '../../../apps/desktop/src/lib/runningApps';
import { ApplicationsSettings } from '../../../apps/desktop/src/views/settings/ApplicationsSettings';
import { LaunchAtLoginSetting } from '../../../apps/desktop/src/views/settings/shared';
import { TrackingSettings } from '../../../apps/desktop/src/views/settings/TrackingSettings';

const settings = vi.hoisted(() => ({
  tracking: {
    enabled: true, startAutomatically: true, pauseWhenIdle: true, idleTimeoutMinutes: 5, notifications: true,
    checkpointSeconds: 15, minimumIntervalSeconds: 2, detectTerminalTools: false,
  },
}));
vi.mock('../../../apps/desktop/src/hooks/useLive', () => ({
  useNow: () => 0,
  useTrackerStatus: () => ({ data: undefined }),
  useTrackerActions: () => ({ pending: false }),
  useSettings: () => ({ data: settings }),
  useApplications: () => ({ data: [{
    id: 'photoshop', displayName: 'Adobe Photoshop', category: 'other', matchers: [{ exe: 'Photoshop.exe' }],
    enabled: true, includeInReports: true, builtIn: true, sortOrder: 0,
  }] }),
}));

const technical = /\.exe|registry|registered|command|\\|executable|matcher/i;

describe('Launch Studio Pulse when Windows starts', () => {
  const row = (over: Partial<StartupStatus>) => renderToStaticMarkup(createElement(LaunchAtLoginSetting, { startup: {
    status: {
      enabled: true, registered: true, approvedByWindows: true, pointsToCurrentExecutable: true,
      ...over,
    },
    loading: false, pending: false, error: null, reload: async () => {}, setEnabled: async () => {},
  } }));

  it('says what it does, and nothing about how', () => {
    expect(row({})).toContain('Opens Studio Pulse when you sign in to Windows.');
    expect(row({})).not.toMatch(technical);
    expect(row({})).not.toContain('sp-banner');
  });

  it('is only off when Windows starts another copy, or has it switched off', () => {
    const off = row({ enabled: false, registered: false, approvedByWindows: null, pointsToCurrentExecutable: false });
    expect(row({ enabled: false, pointsToCurrentExecutable: false })).toBe(off);
    expect(row({ enabled: false, approvedByWindows: false })).toBe(off);
    expect(off).not.toMatch(/sp-banner|sp-badge|another copy|development|Dev build/);
  });
});

describe('Settings › Tracking', () => {
  it('has no timers to tune beyond the idle timeout', () => {
    const html = renderToStaticMarkup(createElement(TrackingSettings, { settings: settings as Settings }));
    expect(html).toContain('Idle timeout');
    expect(html).not.toMatch(/Advanced|Aggregation|Minimum interval|<details/);
  });
});

describe('Settings › Applications', () => {
  it('names applications, not the files they run from', () => {
    const [list = ''] = renderToStaticMarkup(createElement(ApplicationsSettings)).split('Terminal detection');
    expect(list).toContain('1 of 1 applications tracked.');
    expect(list).toContain('Only the application’s name is stored with your time.');
    expect(list.replace(/aria-label="[^"]*"|title="[^"]*"/g, '')).not.toMatch(technical);
  });

  const running = [
    { exeName: 'Photoshop.exe', path: 'C:\\Adobe\\Photoshop.exe', matchedApplicationId: 'photoshop' },
    { exeName: 'my-render_tool.exe', path: 'C:\\Tools\\a\\my-render_tool.exe', matchedApplicationId: null },
    { exeName: 'My-Render_Tool.exe', path: 'C:\\Tools\\b\\My-Render_Tool.exe', matchedApplicationId: null },
    { exeName: 'Blender.exe', path: 'C:\\Blender\\Blender.exe', matchedApplicationId: null },
  ];

  it('offers running apps by name, new ones first, and copies of one app once', () => {
    expect(runningChoices(running, '').map((choice) => [choice.name, choice.exeName])).toEqual([
      ['Blender', 'Blender.exe'], ['My render tool', 'my-render_tool.exe'], ['Photoshop', 'Photoshop.exe'],
    ]);
  });

  it('filters them by that name or the file’s, not by a folder nobody sees', () => {
    const names = (filter: string) => runningChoices(running, filter).map((choice) => choice.name);
    expect(names(' render TOOL')).toEqual(['My render tool']);
    expect(names('photoshop.exe')).toEqual(['Photoshop']);
    expect(names('c:\\tools')).toEqual([]);
  });
});
