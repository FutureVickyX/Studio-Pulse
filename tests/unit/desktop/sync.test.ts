import { describe, expect, it } from 'vitest';
import type { AccountState, AccountStatus, SyncOverview, SyncPhase } from '@studio-pulse/shared-types';

import {
  claimDismissKey,
  claimPrompt,
  claimQuestion,
  relativeTime,
  sidebarSyncLabel,
  uploadProblem,
} from '../../../apps/desktop/src/lib/sync';

const PHASES: readonly SyncPhase[] = [
  'disabled',
  'idle',
  'syncing',
  'waitingForNetwork',
  'backoff',
  'needsSignIn',
  'needsWorkspace',
  'error',
];

const NOW = Date.parse('2026-10-17T12:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;

function overview(phase: SyncPhase, overrides: Partial<SyncOverview> = {}): SyncOverview {
  return {
    phase,
    pendingCount: 0,
    unclaimedCount: 0,
    rejectedCount: 0,
    lastSuccessAt: null,
    lastAttemptAt: null,
    nextAttemptAt: null,
    lastError: null,
    workspaceId: 'ws-1',
    workspaceName: 'Motion Team',
    ...overrides,
  };
}

describe('uploadProblem', () => {
  it.each(PHASES.filter((phase) => phase !== 'error'))('has nothing to say while %s with nothing waiting', (phase) => {
    expect(uploadProblem(overview(phase))).toBeNull();
  });

  it('stays quiet about what is on its way', () => {
    expect(uploadProblem(overview('idle', { pendingCount: 3 }))).toBeNull();
    expect(uploadProblem(overview('syncing', { pendingCount: 3 }))).toBeNull();
  });

  it('says what waits while offline or refused for now, that it is safe, and that it goes by itself', () => {
    expect(uploadProblem(overview('waitingForNetwork', { pendingCount: 1234 }), { formatCount: () => '1,234' })).toEqual({
      tone: 'warning', title: 'You’re offline', canRetry: false,
      text: '1,234 intervals are safe on this device and will upload when the connection is back.',
    });
    expect(uploadProblem(overview('backoff', { pendingCount: 1 }))).toMatchObject({ text: expect.stringMatching(/^1 interval is safe .* again shortly\.$/), canRetry: false });
  });

  it('gives the reason and a way to try again only when uploading has stopped', () => {
    expect(uploadProblem(overview('error', { lastError: 'not a member of this workspace', rejectedCount: 2 }))).toMatchObject({
      tone: 'danger', canRetry: true, text: 'Not a member of this workspace. Nothing is lost: it stays on this device.',
    });
    expect(uploadProblem(overview('error'))?.text).toMatch(/^Uploading stopped\. /);
  });

  it('counts what the server refused for good', () => {
    expect(uploadProblem(overview('idle', { rejectedCount: 2 }))).toMatchObject({ tone: 'warning', title: '2 intervals not uploaded', canRetry: false });
    expect(uploadProblem(overview('waitingForNetwork', { rejectedCount: 1 }))?.title).toBe('1 interval not uploaded');
  });
});

describe('relativeTime', () => {
  it.each([
    [0, 'just now'],
    [-30_000, 'just now'],
    [-50_000, '1 min ago'],
    [-2 * MIN, '2 min ago'],
    [-59 * MIN, '59 min ago'],
    [-59.8 * MIN, '1 h ago'],
    [-3 * HOUR, '3 h ago'],
    [-30 * HOUR, '1 d ago'],
    [-49 * HOUR, '2 d ago'],
    [20_000, 'in a few seconds'],
    [3 * MIN, 'in 3 min'],
    [7 * 24 * HOUR, 'in 7 d'],
  ])('%i ms → %s', (delta, text) => {
    expect(relativeTime(NOW + delta, NOW)).toBe(text);
  });
});

describe('claimPrompt (earlier history is uploaded only with explicit consent)', () => {
  const USER = '00000000-0000-4000-8000-000000000001';

  function account(overrides: Partial<AccountStatus> = {}): AccountStatus {
    return {
      state: 'signedIn',
      configurationError: null,
      userId: USER,
      email: 'ada@studio.test',
      displayName: 'Ada',
      workspaces: [{ id: 'ws-1', name: 'Motion Team', role: 'owner', timeEntryVisibility: 'private' }],
      syncWorkspaceId: 'ws-1',
      ...overrides,
    };
  }

  it('asks nothing when there is no unowned history', () => {
    expect(claimPrompt(account(), overview('idle'))).toEqual({ kind: 'none' });
  });

  it('asks only while signed in', () => {
    for (const state of ['notConfigured', 'signedOut', 'sessionExpired'] as const) {
      expect(claimPrompt(account({ state }), overview('idle', { unclaimedCount: 5 })), state).toEqual({ kind: 'none' });
    }
  });

  it('asks for consent naming the selected workspace', () => {
    expect(claimPrompt(account(), overview('idle', { unclaimedCount: 5 }))).toEqual({
      kind: 'ask',
      count: 5,
      workspaceName: 'Motion Team',
    });
  });

  it('names the workspace from the account selection, not a stale overview', () => {
    const stale = overview('idle', { unclaimedCount: 2, workspaceId: 'ws-old', workspaceName: 'Old Studio' });
    expect(claimPrompt(account(), stale)).toMatchObject({ kind: 'ask', workspaceName: 'Motion Team' });
    // Unknown membership: trust the overview only when it describes the same workspace.
    const unknown = account({ workspaces: [] });
    expect(claimPrompt(unknown, stale)).toMatchObject({ kind: 'ask', workspaceName: null });
    expect(claimPrompt(unknown, overview('idle', { unclaimedCount: 2 }))).toMatchObject({ workspaceName: 'Motion Team' });
  });

  it('asks the user to choose a workspace first when none is selected', () => {
    expect(claimPrompt(account({ syncWorkspaceId: null }), overview('needsWorkspace', { unclaimedCount: 3 }))).toEqual({
      kind: 'chooseWorkspace',
      count: 3,
    });
  });

  it('respects "Keep local only" for exactly that account and count', () => {
    const dismissed = new Set([claimDismissKey(USER, 5)]);
    expect(claimPrompt(account(), overview('idle', { unclaimedCount: 5 }), dismissed)).toEqual({ kind: 'none' });
    // More history recorded during a later signed-out stretch asks again.
    expect(claimPrompt(account(), overview('idle', { unclaimedCount: 6 }), dismissed).kind).toBe('ask');
    // So does another account on the same device.
    const other = account({ userId: '00000000-0000-4000-8000-000000000002' });
    expect(claimPrompt(other, overview('idle', { unclaimedCount: 5 }), dismissed).kind).toBe('ask');
  });

  it('phrases the question as the explicit consent it is', () => {
    expect(claimQuestion(3, 'Motion Team')).toBe(
      '3 intervals were recorded on this device while no account was signed in. Upload them to “Motion Team”?',
    );
    expect(claimQuestion(1, null)).toBe(
      '1 interval was recorded on this device while no account was signed in. Upload it to your workspace?',
    );
    expect(claimQuestion(1234, 'X', { formatCount: () => '1,234' })).toMatch(/^1,234 intervals were/);
  });
});

describe('sidebarSyncLabel', () => {
  function label(account: AccountState | undefined, sync?: SyncOverview) {
    return sidebarSyncLabel({ account, overview: sync, nowMs: NOW });
  }

  it('shows nothing while the account state is unknown, instead of guessing', () => {
    expect(label(undefined, overview('idle'))).toBeNull();
    expect(label('signedIn', undefined)).toBeNull();
  });

  it('says "Local only" when sync is not configured or nobody is signed in', () => {
    expect(label('notConfigured', overview('disabled'))?.text).toBe('Local only');
    expect(label('signedOut', overview('disabled'))?.text).toBe('Local only');
    expect(label('signedOut', undefined)?.text).toBe('Local only');
    expect(label('signedOut', overview('disabled'))?.emphasis).toBe('quiet');
  });

  it('never says "Local only" while signed in', () => {
    for (const phase of PHASES) expect(label('signedIn', overview(phase))?.text, phase).not.toBe('Local only');
  });

  it('asks to sign in when the session expired or pending records need a session', () => {
    expect(label('sessionExpired', overview('needsSignIn'))?.text).toBe('Sync paused — sign in');
    expect(label('sessionExpired', undefined)?.emphasis).toBe('attention');
    expect(label('signedIn', overview('needsSignIn'))?.text).toBe('Sync paused — sign in');
  });

  it('stays quiet while signed out, even with history linked to no account', () => {
    // Signed out, the service reports needsSignIn exactly when unowned history exists. That is
    // local-only mode, not a paused sync: those intervals upload only after a sign-in and a claim.
    const result = label('signedOut', overview('needsSignIn', { unclaimedCount: 3, pendingCount: 0 }));
    expect(result?.text).toBe('Local only');
    expect(result?.emphasis).toBe('quiet');
    expect(result?.title).toContain('3 intervals aren’t linked to any account');
    expect(result?.title).not.toContain('earlier sign-in');
    const one = label('signedOut', overview('needsSignIn', { unclaimedCount: 1, pendingCount: 0 }));
    expect(one?.title).toContain('1 interval isn’t linked');
  });

  it('asks for a workspace when none is selected', () => {
    const result = label('signedIn', overview('needsWorkspace', { workspaceName: null }));
    expect(result?.text).toBe('Choose a workspace');
    expect(result?.emphasis).toBe('attention');
  });

  it('counts what is waiting', () => {
    expect(label('signedIn', overview('idle', { pendingCount: 4 }))?.text).toBe('4 waiting to sync');
    expect(label('signedIn', overview('backoff', { pendingCount: 2 }))?.text).toBe('2 waiting to sync');
    expect(label('signedIn', overview('waitingForNetwork', { pendingCount: 2 }))?.text).toBe('Offline · 2 waiting to sync');
    expect(label('signedIn', overview('waitingForNetwork'))?.text).toBe('Offline');
  });

  it('asks for attention when the server rejected intervals, even if everything else is synced or waiting', () => {
    const lastSuccessAt = new Date(NOW).toISOString();
    const three = label('signedIn', overview('idle', { rejectedCount: 3, lastSuccessAt }));
    expect(three).toMatchObject({ text: '3 intervals not uploaded', emphasis: 'attention' });
    expect(three?.title).toContain('your profile');
    expect(label('signedIn', overview('idle', { rejectedCount: 1, pendingCount: 2 }))?.text).toBe('1 interval not uploaded');
  });

  it('says when it last synced, relative to now', () => {
    const lastSuccessAt = new Date(NOW - 2 * MIN).toISOString();
    expect(label('signedIn', overview('idle', { lastSuccessAt }))?.text).toBe('Synced 2 min ago');
    expect(label('signedIn', overview('idle'))?.text).toBe('Up to date');
  });

  it('never claims a sync in the future when the clock is behind', () => {
    const lastSuccessAt = new Date(NOW + 10 * MIN).toISOString();
    expect(label('signedIn', overview('idle', { lastSuccessAt }))?.text).toBe('Synced just now');
  });

  it('ignores an unreadable timestamp rather than inventing a time', () => {
    expect(label('signedIn', overview('idle', { lastSuccessAt: 'yesterday' }))?.text).toBe('Up to date');
  });

  it('flags errors for attention and stays quiet otherwise', () => {
    expect(label('signedIn', overview('error'))?.emphasis).toBe('attention');
    expect(label('signedIn', overview('syncing'))?.text).toBe('Syncing…');
    expect(label('signedIn', overview('syncing'))?.emphasis).toBe('quiet');
  });

  it('gives every label a longer explanation', () => {
    for (const state of ['notConfigured', 'signedOut', 'sessionExpired', 'signedIn'] as const) {
      for (const phase of PHASES) {
        const result = label(state, overview(phase));
        if (result) expect(result.title.trim(), `${state}/${phase}`).not.toBe('');
      }
    }
  });
});
