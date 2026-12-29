import { describe, expect, it, vi } from 'vitest';
import type { AccountStatus } from '@studio-pulse/shared-types';
import { nextSetupTask } from '@studio-pulse/ui';
import { gettingStartedTasks, loaded, skippedSteps } from '../../../apps/desktop/src/lib/gettingStarted';
import type { SetupFacts } from '../../../apps/desktop/src/lib/gettingStarted';

const signedOut: AccountStatus = {
  state: 'signedOut', configurationError: null, userId: null, email: null, displayName: null, workspaces: [], syncWorkspaceId: null,
};
const signedIn: AccountStatus = {
  ...signedOut, state: 'signedIn', userId: 'u1', email: 'sam@studio.example', displayName: 'Sam Park', syncWorkspaceId: 'w1',
  workspaces: [{ id: 'w1', name: 'Northwind', role: 'member', timeEntryVisibility: 'private' }],
};
/** Just finished the first run: apps chosen, nothing recorded, not signed in. */
const fresh: SetupFacts = {
  applications: [{ enabled: true }, { enabled: false }], recorded: false, startup: { enabled: false }, account: signedOut,
};
const complete: SetupFacts = { applications: [{ enabled: true }], recorded: true, startup: { enabled: true }, account: signedIn };

const tasks = (facts: Partial<SetupFacts>, from = fresh, go = () => {}, signIn = () => {}) =>
  gettingStartedTasks({ ...from, ...facts }, go, signIn);
const state = (facts: Partial<SetupFacts>, from = fresh) => tasks(facts, from).map(({ id, done }) => [id, done]);
const task = (id: string, facts: Partial<SetupFacts>, from = fresh) => tasks(facts, from).find((item) => item.id === id);

describe('getting started', () => {
  it('lists what is really done and what is left', () => {
    expect(state({})).toEqual([
      ['applications', true], ['activity', false], ['startup', false], ['account', false], ['workspace', false],
    ]);
    expect(task('applications', {})?.detail).toBe('1 application is tracked');
    expect(task('applications', { applications: [{ enabled: true }, { enabled: true }] })?.detail).toBe('2 applications are tracked');
    expect(task('applications', { applications: [{ enabled: false }] })?.done).toBe(false);
  });

  it('lets people skip starting with Windows and the account, not the apps or the first activity', () => {
    const optional = (facts: Partial<SetupFacts>) => tasks(facts).filter((item) => item.optional).map((item) => item.id);
    expect(optional({})).toEqual(['startup', 'account', 'workspace']);
  });

  it('signs in from the sign-in window, without leaving the page', () => {
    const go = vi.fn(), signIn = vi.fn();
    tasks({}, fresh, go, signIn).find(({ id }) => id === 'account')?.action?.onSelect();
    expect([go.mock.calls.length, signIn.mock.calls.length]).toEqual([0, 1]);
  });

  it('is empty once everything is done', () => {
    expect(tasks({}, complete)).toEqual([]);
    // Without a sync server there is no account to set up.
    expect(tasks({ account: { ...signedOut, state: 'notConfigured' } }, complete)).toEqual([]);
  });

  it.each(['applications', 'recorded', 'startup', 'account'] as const)('is empty while %s still loads', (fact) => {
    expect(tasks({ [fact]: undefined })).toEqual([]);
  });

  it.each([
    ['applications', 'applications'], ['recorded', 'activity'], ['startup', 'startup'], ['account', 'account'], ['account', 'workspace'],
  ] as const)('leaves out what it could not read (%s: no %s step)', (fact, id) => {
    expect(task(id, { [fact]: null })).toBeUndefined();
    expect(tasks({ [fact]: null }).length).toBeGreaterThan(0);
    expect(tasks({ [fact]: null }, complete)).toEqual([]);
  });

  it('has no account steps without a sync server or with an expired session', () => {
    for (const account of [{ ...signedOut, state: 'notConfigured' }, { ...signedIn, state: 'sessionExpired' }] as const) {
      expect(state({ account }).map(([id]) => id)).toEqual(['applications', 'activity', 'startup']);
    }
  });

  it('offers to choose a workspace only once signed in', () => {
    expect(task('workspace', {})).toMatchObject({ done: false, detail: 'After you sign in', action: undefined });
    const undecided = { account: { ...signedIn, syncWorkspaceId: null } };
    expect(task('account', undecided)).toMatchObject({ done: true, detail: 'Sam Park' });
    expect(task('workspace', undecided)).toMatchObject({ done: false, action: { label: 'Choose workspace' } });
  });

  it('leaves the workspace out with a skipped sign-in, and brings it back after signing in', () => {
    expect(skippedSteps(['account'], signedOut)).toEqual(['account', 'workspace']);
    expect(skippedSteps(['account'], signedIn)).toEqual(['account']);
    expect(skippedSteps(['startup'], signedOut)).toEqual(['startup']);
    expect(skippedSteps(['account'], null)).toEqual(['account']);
  });

  it('names the chosen workspace, if this device knows its name', () => {
    expect(task('workspace', { account: signedIn })).toMatchObject({ done: true, detail: 'Northwind' });
    expect(task('workspace', { account: { ...signedIn, workspaces: [] } })).toMatchObject({ done: true, detail: 'Chosen in your profile' });
  });

  it('leads to the page of each step, and has nothing to click for the first activity', () => {
    const go = vi.fn();
    const all = tasks({ account: signedIn }, fresh, go);
    expect(all.filter((item) => !item.action).map((item) => item.id)).toEqual(['activity']);
    for (const item of all) item.action?.onSelect();
    expect(go.mock.calls).toEqual([['settings/applications'], ['settings/general'], ['settings/profile']]);
    expect(nextSetupTask(all)?.id).toBe('startup');
  });
});

describe('loaded', () => {
  it('tells loading from failed, and keeps the value it has', () => {
    expect(loaded(null, null)).toBeUndefined();
    expect(loaded(undefined, new Error('No'))).toBeNull();
    expect(loaded(false, new Error('No'))).toBe(false);
  });
});
