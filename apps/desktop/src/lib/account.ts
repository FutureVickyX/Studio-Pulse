/**
 * Account and workspace input rules and labels. Pure (no DOM, no `@tauri-apps/api`), unit-tested
 * in tests/unit/desktop. The Rust core and Postgres validate again: these checks only give fast,
 * specific feedback before anything is sent.
 */

import type { AccountStatus, WorkspaceRole, WorkspaceSummary } from '@studio-pulse/shared-types';

/** `workspaces.name`: 1–80 characters after trimming. */
export const NAME_MAX_LENGTH = 80;
/** An invitation code is this many digits. It is text: it can start with a zero. */
export const INVITE_CODE_LENGTH = 6;

function characterCount(value: string): number {
  return Array.from(value).length;
}

// ---------------------------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------------------------

export function normalizeName(raw: string): string {
  return raw.trim();
}

export function workspaceNameError(raw: string): string | null {
  const name = normalizeName(raw);
  if (name === '') return 'Enter a workspace name.';
  if (characterCount(name) > NAME_MAX_LENGTH) return `Use at most ${NAME_MAX_LENGTH} characters.`;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Invitation codes
// ---------------------------------------------------------------------------------------------

/** The digits alone: a code can be written “123 456” or “123-456”. */
export function normalizeInviteCode(raw: string): string {
  return raw.replace(/\D/g, '');
}

export function inviteCodeError(raw: string): string | null {
  return normalizeInviteCode(raw).length === INVITE_CODE_LENGTH
    ? null
    : `Enter the ${INVITE_CODE_LENGTH}-digit code you were sent.`;
}

// ---------------------------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------------------------

export const ROLE_LABELS: Readonly<Record<WorkspaceRole, string>> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
};

// ---------------------------------------------------------------------------------------------
// Account helpers
// ---------------------------------------------------------------------------------------------

/**
 * Whether there is an account on this device. The profile and the team workspace exist only
 * with one. An expired session still belongs to its account; `undefined` is not known yet.
 */
export function hasAccount(state: AccountStatus['state'] | undefined): boolean {
  return state === 'signedIn' || state === 'sessionExpired';
}

/** The workspace this device uploads to, when it is among the known memberships. */
export function selectedWorkspace(account: AccountStatus): WorkspaceSummary | null {
  if (account.state !== 'signedIn' || !account.syncWorkspaceId) return null;
  return account.workspaces.find((workspace) => workspace.id === account.syncWorkspaceId) ?? null;
}

/** Memberships present in `after` but not in `before` (e.g. the workspace an invitation added). */
export function addedWorkspaces(
  before: readonly WorkspaceSummary[],
  after: readonly WorkspaceSummary[],
): WorkspaceSummary[] {
  const known = new Set(before.map((workspace) => workspace.id));
  return after.filter((workspace) => !known.has(workspace.id));
}

/** The name to greet the user with: display name, else email, else a neutral fallback. */
export function accountName(account: Pick<AccountStatus, 'displayName' | 'email'>): string {
  return account.displayName?.trim() || account.email?.trim() || 'Your account';
}

/**
 * Where this device's time goes right now, derived only from the account status. Null while that is
 * unknown, rather than guessing either way. It is called private only when `fresh`, just confirmed
 * by the server: the owner may have changed that since.
 */
export function describeSharing(account: AccountStatus | undefined, fresh: boolean): string | null {
  if (!account) return null;
  if (account.state !== 'signedIn') return 'Nothing leaves this device.';
  if (!account.syncWorkspaceId) return 'Nothing leaves this device until you choose a workspace.';
  const live = 'What you’re working in, and for how long, shows there as it happens.';
  const workspace = selectedWorkspace(account);
  if (!workspace) return live;
  if (workspace.timeEntryVisibility !== 'private') return `${live} The workspace’s owners and admins can see it too.`;
  return fresh ? `${live} Only you can see it.` : live;
}
