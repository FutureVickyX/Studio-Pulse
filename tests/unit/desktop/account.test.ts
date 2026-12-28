import { describe, expect, it } from 'vitest';
import type { AccountStatus, TimeEntryVisibility, WorkspaceRole, WorkspaceSummary } from '@studio-pulse/shared-types';

import {
  accountName,
  addedWorkspaces,
  describeSharing,
  displayNameError,
  emailError,
  INVITE_CODE_LENGTH,
  inviteCodeError,
  NAME_MAX_LENGTH,
  normalizeEmail,
  normalizeInviteCode,
  normalizeName,
  PASSWORD_MAX_BYTES,
  PASSWORD_MIN_LENGTH,
  passwordError,
  ROLE_LABELS,
  selectedWorkspace,
  workspaceNameError,
} from '../../../apps/desktop/src/lib/account';

const ROLES: readonly WorkspaceRole[] = ['owner', 'admin', 'member'];

function workspace(id: string, role: WorkspaceRole, timeEntryVisibility: TimeEntryVisibility = 'private'): WorkspaceSummary {
  return { id, name: `Studio ${id}`, role, timeEntryVisibility };
}

function account(overrides: Partial<AccountStatus> = {}): AccountStatus {
  return {
    state: 'signedIn',
    configurationError: null,
    userId: '00000000-0000-4000-8000-000000000001',
    email: 'ada@studio.test',
    displayName: 'Ada',
    workspaces: [],
    syncWorkspaceId: null,
    ...overrides,
  };
}

describe('email', () => {
  it.each(['ada@studio.com', 'a.b+tag@sub.studio.co.uk', 'x@localhost', '  ada@studio.com  ', 'ADA@STUDIO.COM'])(
    'accepts %s',
    (value) => {
      expect(emailError(value)).toBeNull();
    },
  );

  it('asks for an address when empty or blank', () => {
    expect(emailError('')).toBe('Enter an email address.');
    expect(emailError('   ')).toBe('Enter an email address.');
  });

  it.each(['ada', '@studio.com', 'ada@', 'ada@@studio.com', 'a da@studio.com', 'ada@.studio.com', 'ada@studio.', 'ada@studio..com'])(
    'rejects %s',
    (value) => {
      expect(emailError(value)).toMatch(/valid email address/);
    },
  );

  it('rejects addresses longer than 254 characters', () => {
    const long = `${'a'.repeat(250)}@b.co`;
    expect(emailError(long)).toMatch(/at most 254/);
  });

  it('trims surrounding whitespace and changes nothing else', () => {
    expect(normalizeEmail('  Ada@Studio.com \n')).toBe('Ada@Studio.com');
  });
});

describe('password', () => {
  it('only requires something for sign-in (the server decides)', () => {
    expect(passwordError('', 'signIn')).toBe('Enter your password.');
    expect(passwordError('x', 'signIn')).toBeNull();
    expect(passwordError('   ', 'signIn')).toBeNull();
  });

  it(`requires at least ${PASSWORD_MIN_LENGTH} characters for a new account`, () => {
    expect(passwordError('', 'signUp')).toBe('Enter your password.');
    expect(passwordError('a'.repeat(PASSWORD_MIN_LENGTH - 1), 'signUp')).toMatch(/at least 8/);
    expect(passwordError('a'.repeat(PASSWORD_MIN_LENGTH), 'signUp')).toBeNull();
  });

  it('counts characters, not UTF-16 units, for the minimum', () => {
    // 7 emoji are 14 UTF-16 units but still only 7 characters.
    expect(passwordError('🎨'.repeat(7), 'signUp')).toMatch(/at least 8/);
    expect(passwordError('🎨'.repeat(8), 'signUp')).toBeNull();
  });

  it('rejects an all-space password for a new account', () => {
    expect(passwordError(' '.repeat(12), 'signUp')).toMatch(/only spaces/);
  });

  it(`rejects new passwords over ${PASSWORD_MAX_BYTES} UTF-8 bytes (Supabase Auth limit)`, () => {
    expect(passwordError('a'.repeat(PASSWORD_MAX_BYTES), 'signUp')).toBeNull();
    expect(passwordError('a'.repeat(PASSWORD_MAX_BYTES + 1), 'signUp')).toMatch(/at most 72/);
    // 19 four-byte characters = 76 bytes.
    expect(passwordError('🎨'.repeat(19), 'signUp')).toMatch(/at most 72/);
  });

  it('never trims: surrounding spaces are part of the password', () => {
    expect(passwordError('  secret  ', 'signUp')).toBeNull();
  });
});

describe('names', () => {
  it('requires a display name and a workspace name', () => {
    expect(displayNameError('  ')).toMatch(/Enter your name/);
    expect(workspaceNameError('')).toBe('Enter a workspace name.');
    expect(displayNameError('Ada Lovelace')).toBeNull();
    expect(workspaceNameError('Motion Team')).toBeNull();
  });

  it(`allows at most ${NAME_MAX_LENGTH} characters after trimming (the database checks)`, () => {
    expect(workspaceNameError(`  ${'x'.repeat(NAME_MAX_LENGTH)}  `)).toBeNull();
    expect(workspaceNameError('x'.repeat(NAME_MAX_LENGTH + 1))).toMatch(/at most 80/);
    expect(displayNameError('é'.repeat(NAME_MAX_LENGTH + 1))).toMatch(/at most 80/);
  });

  it('trims names before they are sent', () => {
    expect(normalizeName('  Motion Team \t')).toBe('Motion Team');
  });
});

describe('invitation codes', () => {
  it('are 6 digits, however they were written down', () => {
    expect(INVITE_CODE_LENGTH).toBe(6);
    for (const written of ['123456', '123 456', '123-456', ' 123456\r\n', '123\u00a0456']) {
      expect(inviteCodeError(written), JSON.stringify(written)).toBeNull();
      expect(normalizeInviteCode(written), JSON.stringify(written)).toBe('123456');
    }
  });

  it('keep their leading zeros', () => {
    expect(normalizeInviteCode('000 042')).toBe('000042');
    expect(inviteCodeError('000042')).toBeNull();
  });

  it.each(['', '   ', 'abcdef', '12345', '1234567', 'a1b2c3d4e5f60718293a4b5c6d7e8f90'])('asks for all 6 digits, and no more, for %o', (raw) => {
    expect(inviteCodeError(raw)).toBe('Enter the 6-digit code you were sent.');
  });
});

describe('roles', () => {
  it('labels every role', () => {
    for (const role of ROLES) expect(ROLE_LABELS[role].trim()).not.toBe('');
  });
});

describe('account helpers', () => {
  const a = workspace('a', 'owner');
  const b = workspace('b', 'member', 'admins');

  it('finds the selected sync workspace among the memberships', () => {
    expect(selectedWorkspace(account({ workspaces: [a, b], syncWorkspaceId: 'b' }))).toEqual(b);
  });

  it('returns null without a selection, for an unknown id, or when not signed in', () => {
    expect(selectedWorkspace(account({ workspaces: [a] }))).toBeNull();
    expect(selectedWorkspace(account({ workspaces: [a], syncWorkspaceId: 'zzz' }))).toBeNull();
    expect(selectedWorkspace(account({ state: 'sessionExpired', workspaces: [a], syncWorkspaceId: 'a' }))).toBeNull();
  });

  it('reports the memberships an operation added', () => {
    expect(addedWorkspaces([a], [a, b])).toEqual([b]);
    expect(addedWorkspaces([a, b], [a, b])).toEqual([]);
    expect(addedWorkspaces([], [])).toEqual([]);
  });

  it('never implies an upload unless signed in with a workspace', () => {
    expect(describeSharing(undefined, true)).toBeNull();
    for (const status of [
      account({ state: 'notConfigured', userId: null, email: null }),
      account({ state: 'signedOut', userId: null, email: null }),
      account({ state: 'sessionExpired', workspaces: [a], syncWorkspaceId: 'a' }),
      account({ workspaces: [a], syncWorkspaceId: null }),
    ]) expect(describeSharing(status, true), status.state).toMatch(/^Nothing leaves this device/);
  });

  it('says that it shows live, and to whom', () => {
    const live = 'What you’re working in, and for how long, shows there as it happens.';
    expect(describeSharing(account({ workspaces: [a], syncWorkspaceId: 'a' }), true)).toBe(`${live} Only you can see it.`);
    expect(describeSharing(account({ workspaces: [b], syncWorkspaceId: 'b' }), false)).toBe(`${live} The workspace’s owners and admins can see it too.`);
    // Its owner may have opened it to the admins since this was last read.
    expect(describeSharing(account({ workspaces: [a], syncWorkspaceId: 'a' }), false)).toBe(live);
    // Not in the list this device last fetched: nothing is claimed about who sees it.
    expect(describeSharing(account({ workspaces: [], syncWorkspaceId: 'zzz' }), true)).toBe(live);
  });

  it('names the account by display name, then email, then a neutral fallback', () => {
    expect(accountName({ displayName: ' Ada ', email: 'ada@studio.test' })).toBe('Ada');
    expect(accountName({ displayName: '  ', email: 'ada@studio.test' })).toBe('ada@studio.test');
    expect(accountName({ displayName: null, email: null })).toBe('Your account');
  });
});
