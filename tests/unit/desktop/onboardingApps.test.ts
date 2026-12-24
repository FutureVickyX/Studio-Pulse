import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_APPLICATIONS } from '@studio-pulse/shared-types';
import type { ApplicationDefinition } from '@studio-pulse/shared-types';
import { ApplicationsStep } from '../../../apps/desktop/src/app/Onboarding';
import { appColumns, shortAppName, shortColumns, SHORT_COLUMN } from '../../../apps/desktop/src/lib/onboardingApps';

vi.mock('../../../apps/desktop/src/hooks/useLive', () => ({ useApplications: () => ({ data: undefined }), storeSettings: () => {} }));
vi.mock('../../../apps/desktop/src/views/settings/shared', () => ({
  LaunchAtLoginSetting: () => null, SwitchSetting: () => null, useSettingsPatcher: () => ({ isPending: () => false, errorFor: () => null }),
}));

const APPS: ApplicationDefinition[] = DEFAULT_APPLICATIONS.map((app, sortOrder) => ({
  ...app, sortOrder, enabled: app.enabledByDefault, includeInReports: true, builtIn: true, createdAt: '', updatedAt: '',
}));
const names = (columns: ReturnType<typeof appColumns>) => columns.map((column) => column.flatMap((group) => group.apps.map((app) => app.displayName)));
const categories = (columns: ReturnType<typeof appColumns>) => columns.map((column) => column.map((group) => group.category));

describe('the application list in onboarding', () => {
  it('puts every application in one of three columns, by category', () => {
    const columns = appColumns(APPS);
    expect(categories(columns)).toEqual([['design', 'motion', 'video', '3d', 'photo'], ['audio', 'publishing', 'code'], ['ai']]);
    expect(names(columns).flat().sort()).toEqual(APPS.map((app) => app.displayName).sort());
  });

  it('keeps an application of any other category, and leaves out empty ones', () => {
    const own: ApplicationDefinition = { ...APPS[0]!, id: 'own', displayName: 'My tool', category: 'other' };
    expect(categories(appColumns([own]))).toEqual([['other']]);
  });

  it('starts with eight a column, whole groups only where they fit', () => {
    const short = shortColumns(appColumns(APPS));
    expect(names(short).map((column) => column.length)).toEqual([SHORT_COLUMN, 4, SHORT_COLUMN]);
    expect(names(short)[2]).toEqual(['Claude', 'ChatGPT', 'Grok Build', 'Claude Code', 'Codex CLI', 'Copilot CLI', 'Grok Build CLI', 'Windsurf (Devin Desktop)']);
    // No heading without an application under it.
    expect(categories(short)).toEqual([['design'], ['audio', 'publishing', 'code'], ['ai']]);
  });

  it('shortens a built-in name to what fits the column, but never the user’s own', () => {
    expect(APPS.filter((app) => shortAppName(app) !== app.displayName).map(shortAppName)).toEqual(['Windsurf']);
    expect(shortAppName({ displayName: 'Render (beta)', builtIn: false })).toBe('Render (beta)');
  });
});

describe('the Applications step', () => {
  const step = (applications: ApplicationDefinition[]) => renderToStaticMarkup(createElement(ApplicationsStep, {
    headingRef: createRef<HTMLHeadingElement>(), applications, error: null, onRetry: () => {},
    selected: new Set(['figma', 'blender']), onChange: () => {},
  }));

  it('shows the short list with Show more, and counts what is selected but not shown', () => {
    const html = step(APPS);
    expect(html.match(/type="checkbox"/g)).toHaveLength(20);
    expect(html).not.toContain('Blender');
    expect(html).toContain('2 applications selected');
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*?Show more/s);
  });

  it('has no Show more when everything fits', () => {
    expect(step(APPS.slice(0, 3))).not.toContain('Show more');
  });

  it('leaves the terminal explanation to Settings', () => {
    expect(step(APPS)).toContain('Claude Code');
    expect(step(APPS)).not.toContain('Detect AI coding tools');
  });
});
