import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceContext, keys } from '../../../apps/web/src/app/workspace';
import type { WorkspaceContextValue } from '../../../apps/web/src/app/workspace';
import { gettingStartedKey } from '../../../apps/web/src/lib/gettingStarted';
import { clearQueries, seedQueryData } from '../../../apps/web/src/lib/store';
import { OverviewView } from '../../../apps/web/src/views/OverviewView';

const WELCOME = 'Your workspace is ready';
const CHECKLIST = 'Getting started';
const row = { id: 'r1', created_at: '2026-12-05T12:00:00Z', updated_at: '2026-12-05T12:00:00Z', archived_at: null };
const project = { ...row, name: 'Aurora', status: 'active', lead_id: null };
const task = { ...row, title: 'Storyboard', status: 'todo', priority: 'normal', assignee_id: null, due_date: null, project_id: null };
const note = { ...row, title: 'Kickoff', body: '', visibility: 'workspace' };

function render(userId = 'u1'): string {
  const value = {
    client: {}, members: [], workspaces: [], workspace: { id: 'ws', name: 'Northwind', role: 'owner', timeEntryVisibility: 'private' },
    user: { id: userId, email: null, displayName: 'Ana Member' }, nav: { location: {}, navigate: () => {}, openTask: () => {} }, memberName: String,
  } as unknown as WorkspaceContextValue;
  return renderToStaticMarkup(createElement(WorkspaceContext.Provider, { value }, createElement(OverviewView)));
}

function seed(over: Partial<Record<'members' | 'projects' | 'tasks' | 'notes' | 'time', unknown[]>> = {}) {
  const data = { members: [{ userId: 'u1' }], projects: [], tasks: [], notes: [], time: [], ...over };
  seedQueryData(keys.members('ws'), data.members);
  seedQueryData(keys.projects('ws'), data.projects);
  seedQueryData(keys.tasks('ws'), data.tasks);
  seedQueryData(keys.notes('ws'), data.notes);
  seedQueryData('ws:ws:time:mine:any', data.time);
}
const seedExtras = () => {
  seedQueryData(keys.created('ws'), '2026-12-04T12:00:00Z');
  seedQueryData(keys.invitations('ws'), [{ id: 'i1' }]);
};

afterEach(() => {
  clearQueries();
  vi.unstubAllGlobals();
});

describe('Overview setup checklist', () => {
  it('takes the place of the welcome card in an empty workspace', () => {
    seed();
    seedExtras();
    const html = render();
    expect(html).toContain(CHECKLIST);
    expect(html).toContain('1 invitation pending');
    expect(html).not.toContain(WELCOME);
  });

  it('shows neither until everything it says is known', () => {
    seed();
    const html = render();
    expect(html).not.toContain(CHECKLIST);
    expect(html).not.toContain(WELCOME);
    expect(html).toContain('aria-label="Loading your workspace"');
  });

  it('stands above the usual cards while something is left', () => {
    seed({ projects: [project], tasks: [task] });
    seedExtras();
    const html = render();
    expect(html).toContain('3 of 6 done');
    expect(html.indexOf(CHECKLIST)).toBeLessThan(html.indexOf('Needs your attention'));
  });

  it('is absent once every step is done; until that is known the page waits, so nothing moves', () => {
    const done = { members: [{ userId: 'u1' }, { userId: 'u2' }], projects: [project], tasks: [task], notes: [note], time: [{ id: 't1' }] };
    seed(done);
    const finished = render();
    expect(finished).toContain('Needs your attention');
    expect(finished).not.toContain(CHECKLIST);

    clearQueries();
    seedQueryData(keys.projects('ws'), done.projects);
    seedQueryData(keys.tasks('ws'), done.tasks);
    seedQueryData(keys.notes('ws'), done.notes);
    const waiting = render();
    expect(waiting).toContain('aria-label="Loading your workspace"');
    expect(waiting).not.toContain('Needs your attention');
  });

  it('gives way to the welcome card when hidden', () => {
    vi.stubGlobal('window', { localStorage: { getItem: (key: string) => (key === gettingStartedKey('u-hidden', 'ws') ? 'true' : null) } });
    seed();
    seedExtras();
    const html = render('u-hidden');
    expect(html).toContain(WELCOME);
    expect(html).not.toContain(CHECKLIST);
  });
});
