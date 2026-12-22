import type { StudioPulseClient } from '@studio-pulse/database';
import { describe, expect, it } from 'vitest';

import { changePassword } from '../../../apps/web/src/lib/settings';

type Failure = { code?: string; message: string; status?: number } | null;

/** Records the calls in order. Each step answers with the error given for it. */
function account({ signIn = null, update = null, signOut = null }: { signIn?: Failure; update?: Failure; signOut?: Failure } = {}) {
  const calls: unknown[] = [];
  const step = (name: string, error: Failure) => async (input: unknown) => {
    calls.push([name, input]);
    return { data: {}, error };
  };
  const client = { auth: {
    signInWithPassword: step('signIn', signIn), updateUser: step('update', update), signOut: step('signOut', signOut),
  } } as unknown as StudioPulseClient;
  return { calls, change: () => changePassword(client, 'sam@example.com', 'old password', 'new password') };
}

describe('changePassword', () => {
  it('checks the current password, sets the new one, then signs out everywhere else', async () => {
    const { calls, change } = account();
    expect(await change()).toEqual({ status: 'changed', othersSignedOut: true });
    expect(calls).toEqual([
      ['signIn', { email: 'sam@example.com', password: 'old password' }],
      ['update', { password: 'new password' }],
      ['signOut', { scope: 'others' }],
    ]);
  });

  it('changes nothing when the current password is wrong', async () => {
    const { calls, change } = account({ signIn: { code: 'invalid_credentials', message: 'Invalid login credentials' } });
    expect(await change()).toMatchObject({ status: 'refused', field: 'current' });
    expect(calls).toHaveLength(1);
  });

  it('does not blame the current password for another failure', async () => {
    const { calls, change } = account({ signIn: { code: 'over_request_rate_limit', message: 'Too many requests', status: 429 } });
    expect(await change()).toMatchObject({ status: 'refused', field: null });
    expect(calls).toHaveLength(1);
  });

  it.each(['same_password', 'weak_password'])('points at the new password for %s and leaves other devices alone', async (code) => {
    const { calls, change } = account({ update: { code, message: 'No' } });
    expect(await change()).toMatchObject({ status: 'refused', field: 'new' });
    expect(calls).toHaveLength(2);
  });

  it('reports the change truthfully when signing out elsewhere fails', async () => {
    const { change } = account({ signOut: { message: 'Failed to fetch' } });
    expect(await change()).toEqual({ status: 'changed', othersSignedOut: false });
  });
});
