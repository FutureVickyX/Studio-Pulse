/** What Settings and the workspace setup read and change (Supabase calls only). */

import type { StudioPulseClient } from '@studio-pulse/database';

import { fail } from './api';
import { asProblem } from './errors';
import type { Problem } from './errors';
import type { WorkspaceInfo } from './model';

export type Visibility = WorkspaceInfo['timeEntryVisibility'];

/** The database lets only you change your own name. */
export async function renameProfile(client: StudioPulseClient, userId: string, name: string): Promise<void> {
  const { error, count } = await client.from('profiles').update({ display_name: name.trim() }, { count: 'exact' }).eq('id', userId);
  if (error) fail(error);
  if (count === 0) fail({ code: '42501' });
}

/** Owners and admins. A refused change matches no row, without an error. */
export async function renameWorkspace(client: StudioPulseClient, workspaceId: string, name: string): Promise<void> {
  const { error, count } = await client.from('workspaces').update({ name: name.trim() }, { count: 'exact' }).eq('id', workspaceId);
  if (error) fail(error);
  if (count === 0) fail({ code: '42501' });
}

/** Owners. */
export async function setTimeEntryVisibility(client: StudioPulseClient, workspaceId: string, visibility: Visibility): Promise<void> {
  const { error } = await client.rpc('set_time_entry_visibility', { p_workspace_id: workspaceId, p_visibility: visibility });
  if (error) fail(error);
}

/** Owners. Everything in the workspace goes with it, for everyone. */
export async function deleteWorkspace(client: StudioPulseClient, workspaceId: string): Promise<void> {
  const { error, count } = await client.from('workspaces').delete({ count: 'exact' }).eq('id', workspaceId);
  if (error) fail(error);
  if (count === 0) fail({ code: '42501' });
}

export async function workspaceCreatedAt(client: StudioPulseClient, workspaceId: string): Promise<string | null> {
  const { data, error } = await client.from('workspaces').select('created_at').eq('id', workspaceId).maybeSingle();
  if (error) fail(error);
  return data?.created_at ?? null;
}

export interface PendingInvitation {
  readonly id: string;
  readonly email: string;
  readonly role: WorkspaceInfo['role'];
  readonly expiresAt: string;
  /** Ten wrong codes were entered: this one no longer works. */
  readonly locked: boolean;
}

/** Invitations nobody answered yet. Only owners and admins may read them. */
export async function listPendingInvitations(client: StudioPulseClient, workspaceId: string): Promise<PendingInvitation[]> {
  const { data, error } = await client
    .from('workspace_invitations')
    .select('id, email, role, expires_at, failed_attempts')
    .eq('workspace_id', workspaceId)
    .is('accepted_at', null)
    .is('revoked_at', null)
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) fail(error);
  return data.map((row) => ({ id: row.id, email: row.email, role: row.role, expiresAt: row.expires_at, locked: row.failed_attempts >= 10 }));
}

export async function revokeInvitation(client: StudioPulseClient, invitationId: string): Promise<void> {
  const { error } = await client.rpc('revoke_invitation', { p_invitation_id: invitationId });
  if (error) fail(error);
}

export interface SignInDetails {
  readonly emailConfirmed: boolean;
  readonly lastSignInAt: string | null;
  readonly createdAt: string;
}

export async function readSignInDetails(client: StudioPulseClient): Promise<SignInDetails> {
  const { data, error } = await client.auth.getUser();
  if (error) fail(error);
  const { email_confirmed_at, last_sign_in_at, created_at } = data.user;
  return { emailConfirmed: Boolean(email_confirmed_at), lastSignInAt: last_sign_in_at ?? null, createdAt: created_at };
}

/** Ends every other session of this account, the desktop app's included. This one stays. */
export async function signOutOthers(client: StudioPulseClient): Promise<void> {
  const { error } = await client.auth.signOut({ scope: 'others' });
  if (error) fail(error);
}

export type PasswordChange =
  | { readonly status: 'changed'; /** The other sessions were ended too. */ readonly othersSignedOut: boolean }
  /** `field` is the one to correct, when it is one of the two. */
  | { readonly status: 'refused'; readonly field: 'current' | 'new' | null; readonly problem: Problem };

/**
 * Signs in again with the current password first: an unlocked browser alone can't change it, and
 * Supabase asks for a recent sign-in. Then sets the new one and signs out everywhere else, so
 * someone who knew the old password doesn't stay signed in.
 */
export async function changePassword(
  client: StudioPulseClient,
  email: string,
  current: string,
  next: string,
): Promise<PasswordChange> {
  const again = await client.auth.signInWithPassword({ email, password: current });
  if (again.error) {
    const wrong = again.error.code === 'invalid_credentials';
    return {
      status: 'refused',
      field: wrong ? 'current' : null,
      problem: wrong ? { kind: 'invalid', message: 'That isn’t your current password.', code: again.error.code } : asProblem(again.error),
    };
  }
  const { error } = await client.auth.updateUser({ password: next });
  if (error) {
    if (error.code === 'same_password')
      return { status: 'refused', field: 'new', problem: { kind: 'invalid', message: 'That is already your password. Choose a different one.', code: error.code } };
    return { status: 'refused', field: error.code === 'weak_password' ? 'new' : null, problem: asProblem(error) };
  }
  const others = await client.auth.signOut({ scope: 'others' });
  return { status: 'changed', othersSignedOut: !others.error };
}
