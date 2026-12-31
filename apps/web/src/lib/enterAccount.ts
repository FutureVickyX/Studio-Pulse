/** Signing in and creating an account: what the form sends, and what came of it. */

import type { Session } from '@supabase/supabase-js';
import type { StudioPulseClient } from '@studio-pulse/database';

import { asProblem } from './errors';
import type { Problem } from './errors';

export interface AccountFields {
  email: string;
  password: string;
  /** For a new account. */
  name: string;
  /**
   * Where a new account's confirmation link leads, when it is in the project's Redirect URLs
   * (otherwise to the Site URL). An origin only: the answer arrives as a #fragment, which a #/route
   * in the address would break (signInLink.ts).
   */
  returnTo: string;
}

export type Entered =
  | { status: 'signedIn'; session: Session }
  /** The account is there, but its address has to be confirmed before anybody can sign in to it. */
  | { status: 'checkEmail' }
  | { status: 'problem'; problem: Problem };

export async function enterAccount(client: StudioPulseClient, mode: 'signIn' | 'signUp', fields: AccountFields): Promise<Entered> {
  const email = fields.email.trim();
  const { password } = fields;
  try {
    const { data, error } = mode === 'signIn'
      ? await client.auth.signInWithPassword({ email, password })
      : await client.auth.signUp({ email, password, options: { data: { display_name: fields.name.trim() }, emailRedirectTo: fields.returnTo } });
    if (error) return { status: 'problem', problem: asProblem(error) };
    return data.session ? { status: 'signedIn', session: data.session } : { status: 'checkEmail' };
  } catch (error) {
    return { status: 'problem', problem: asProblem(error) };
  }
}
