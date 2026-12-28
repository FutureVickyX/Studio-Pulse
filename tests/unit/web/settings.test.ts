/// <reference types="vite/client" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { keys, WorkspaceContext } from '../../../apps/web/src/app/workspace';
import type { WorkspaceContextValue } from '../../../apps/web/src/app/workspace';
import type { Note, Project, Task, WorkspaceInfo } from '../../../apps/web/src/lib/model';
import type { SettingsTab } from '../../../apps/web/src/lib/router';
import { formatLongDate } from '../../../apps/web/src/lib/format';
import { clearQueries, seedQueryData } from '../../../apps/web/src/lib/store';
import { describeKind } from '../../../apps/web/src/views/settings/ExportSettings';
import { signInKey } from '../../../apps/web/src/views/settings/parts';
import { checkPasswords, PASSWORD_MIN } from '../../../apps/web/src/views/settings/SecuritySettings';
import { invitationNote } from '../../../apps/web/src/views/settings/PeopleCard';
import { SettingsView } from '../../../apps/web/src/views/settings/SettingsView';
import { deletionSummary } from '../../../apps/web/src/views/settings/WorkspaceSettings';

const noop = () => {};
const DATE = '2026-05-04T12:00:00Z';

interface Options {
  role?: WorkspaceInfo['role'];
  visibility?: 'private' | 'admins';
  email?: string | null;
}

function render(tab: SettingsTab, { role = 'owner', visibility = 'private', email = 'ana@example.com' }: Options = {}): string {
  const workspace = { id: 'ws', name: 'Northwind Studio', role, timeEntryVisibility: visibility };
  const value = {
    client: {}, workspace, workspaces: [workspace, { ...workspace, id: 'w2', name: 'Fable House', role: 'member' }],
    user: { id: 'u1', email, displayName: 'Ana Member' },
    members: [{ userId: 'u1', displayName: 'Ana Member', role }, { userId: 'u2', displayName: 'Ben Mate', role: 'member' }],
    nav: { location: { route: { name: 'settings', tab }, taskId: null }, navigate: noop, openTask: noop },
    memberName: String, selectWorkspace: noop, reloadWorkspaces: noop, signOut: noop,
  } as unknown as WorkspaceContextValue;
  return renderToStaticMarkup(createElement(WorkspaceContext.Provider, { value }, createElement(SettingsView, { tab })));
}

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const buttons = (html: string) => [...html.matchAll(/<button.*?<\/button>/gs)].map(([button]) => text(button).trim());
/** What is under a panel: here the Export button. */
const footer = (html: string) => html.split('sp-split__footer')[1] ?? '';
const signIn = (emailConfirmed: boolean) => seedQueryData(signInKey('u1'), { emailConfirmed, lastSignInAt: DATE, createdAt: DATE });

const project = (createdBy: string) => ({ id: 'p1', name: 'One', lead_id: null, created_by: createdBy }) as Project;

beforeEach(() => {
  seedQueryData(keys.projects('ws'), [project('u1')]);
  seedQueryData(keys.tasks('ws'), ['t1', 't2'].map((id) => ({ id, title: id, assignee_id: null, created_by: 'u1' }) as Task));
  seedQueryData(keys.notes('ws'), [] as Note[]);
});
afterEach(clearQueries);

describe('Settings › Profile', () => {
  it('shows the name to change, the email to read, and every workspace', () => {
    signIn(true);
    const html = render('profile');
    expect(html).toMatch(/<input[^>]*value="Ana Member"/);
    expect(text(html)).toContain('ana@example.com Verified');
    expect(text(html)).toContain('Other workspace Fable House · Member');
    expect(html.match(/<input/g)).toHaveLength(2); // the name, and a code to join another workspace
    expect(text(html)).toContain('Join another workspace');
  });

  it('says verified only when the sign-in details do, and offers to save only a change', () => {
    expect(render('profile')).not.toContain('Verified');
    signIn(false);
    const html = render('profile');
    expect(html).not.toContain('Verified');
    expect(buttons(html)).not.toContain('Save');
  });
});

describe('Settings › Workspace', () => {
  it('lets an owner change everything, invite and delete', () => {
    const html = render('workspace');
    expect(html).toMatch(/<input[^>]*value="Northwind Studio"/);
    expect(html).toMatch(/<select[^>]*>.*Private to each person.*Owners and admins.*<\/select>/s);
    expect(buttons(html)).toEqual(expect.arrayContaining(['Delete workspace', 'Create invitation']));
    expect(text(html)).toContain('Removes 1 project, 2 tasks, every note, every client report and all uploaded time, for everyone.');
  });

  it('lets an admin rename and invite, but only read who sees tracked time', () => {
    const html = render('workspace', { role: 'admin', visibility: 'admins' });
    expect(html).toMatch(/<input[^>]*value="Northwind Studio"/);
    expect(html).not.toContain('<select');
    expect(text(html)).toContain('Only an owner can change this.');
    expect(buttons(html)).toContain('Create invitation');
    expect(html).not.toContain('Delete workspace');
  });

  it('gives a member the facts and no controls', () => {
    const html = render('workspace', { role: 'member' });
    expect(html).not.toMatch(/<input|<select|Delete workspace|Create invitation|Pending invitations/);
    expect(text(html)).toContain('Owners and admins can change it.');
    expect(text(html)).toMatch(/People .*Ana Member You Member .*Ben Mate Member/);
  });

  it('lists pending invitations, each with its own way to revoke it', () => {
    seedQueryData(keys.invitations('ws'), [{ id: 'i1', email: 'jo@example.com', role: 'member', expiresAt: DATE }]);
    expect(render('workspace')).toContain('aria-label="Revoke the invitation for jo@example.com"');
    seedQueryData(keys.invitations('ws'), []);
    expect(render('workspace')).toContain('No one is waiting to join.');
  });
});

describe('What deleting a workspace takes away', () => {
  it.each([
    [{ projects: 0, tasks: 0, people: 1 }, 'Removes every note, every client report and all uploaded time. Report links sent to clients stop working.'],
    [{ projects: 3, tasks: 1, people: 4 }, 'Removes 3 projects, 1 task, every note, every client report and all uploaded time, for everyone. Report links sent to clients stop working.'],
    [{ projects: 3, tasks: undefined, people: 1 }, 'Removes every project and task, every note, every client report and all uploaded time. Report links sent to clients stop working.'],
  ])('%o', (counts, sentence) => expect(deletionSummary(counts)).toBe(sentence));
});

describe('Settings › Export', () => {
  it('starts with everything but time, and leaves out what is empty', () => {
    const html = render('export');
    const boxes = [...html.matchAll(/<input[^>]*type="checkbox"[^>]*>/g)].map(([box]) => [/ checked=""/.test(box), / disabled=""/.test(box)]);
    expect(boxes).toEqual([[true, false], [true, false], [false, true], [false, false]]);
    expect(text(html)).toContain('Nothing is emailed or uploaded.');
    expect(footer(html)).not.toContain('disabled');
  });

  it('waits for the name of someone who has left', () => {
    seedQueryData(keys.projects('ws'), [project('gone')]);
    expect(footer(render('export'))).toContain('disabled=""');
    seedQueryData(keys.profiles('ws', 'gone'), new Map([['gone', 'Cleo Past']]));
    expect(footer(render('export'))).not.toContain('disabled');
  });

  it('has nothing to export from an empty workspace', () => {
    seedQueryData(keys.projects('ws'), []);
    seedQueryData(keys.tasks('ws'), []);
    expect(footer(render('export'))).toContain('disabled=""');
  });

  it('counts rows in words', () => {
    expect(describeKind('projects', 1)).toBe('1 project');
    expect(describeKind('notes', 4, 'loading', 2)).toBe('4 notes, 2 private to you');
    expect(describeKind('tasks', 0)).toBe('No tasks yet');
    expect([describeKind('tasks', undefined), describeKind('tasks', undefined, 'failed')]).toEqual(['Loading tasks…', 'Not loaded']);
    expect((['waiting', 'loading', 'failed'] as const).map((reading) => describeKind('time', undefined, reading)))
      .toEqual(['Only your own. Loaded when you choose it.', 'Loading your time…', 'Not loaded']);
  });
});

describe('Settings › Security', () => {
  it('shows what is known about signing in, and the two real actions', () => {
    signIn(false);
    const html = render('security');
    expect(text(html)).toContain('Sign-in email Not confirmed ana@example.com');
    expect(text(html)).toMatch(/Last sign-in May 4, 2026.*Account created May 4, 2026/);
    expect(buttons(html)).toEqual(expect.arrayContaining(['Change password', 'Sign out everywhere else']));
    expect(html).not.toContain('type="password"');
  });

  it('claims nothing about the email before it is known, and offers no password without one', () => {
    expect(render('security')).not.toMatch(/Verified|Not confirmed/);
    expect(buttons(render('security', { email: null }))).not.toContain('Change password');
  });

  it('checks both passwords before asking the server', () => {
    expect(checkPasswords('', 'long enough')?.field).toBe('current');
    expect(checkPasswords('old', 'x'.repeat(PASSWORD_MIN - 1))?.field).toBe('new');
    expect(checkPasswords('old', 'x'.repeat(PASSWORD_MIN))).toBeNull();
  });
});

describe('Settings › Appearance', () => {
  it('says the choices stay in this browser', () => {
    expect(text(render('appearance'))).toContain('Kept in this browser.');
  });
});

describe('invitations still waiting', () => {
  const invitation = { id: 'i1', email: 'sam@studio.example', role: 'member' as const, expiresAt: '2026-12-30T12:00:00Z' };

  it('say when they expire, or that the code no longer works', () => {
    expect(invitationNote({ ...invitation, locked: false })).toBe(`Member · Expires ${formatLongDate(invitation.expiresAt)}`);
    expect(invitationNote({ ...invitation, locked: true })).toBe('Member · Too many wrong codes. Invite them again.');
  });
});
