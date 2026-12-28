/**
 * Supabase's e-mailed links come back with a session in the address (`#access_token=…`). It is
 * ended and thrown away: anyone can write such a link with a session of their own, and opening it
 * would silently move people into that account. Confirming an address still works, because it happens
 * before the browser gets here; people then sign in themselves.
 */

import { readSupabaseConfig } from '@studio-pulse/database';

import type { WorkspaceEnv } from './supabase';

/** `confirmed`: their address was confirmed. `failed`: the link was used up or too old. */
export type SignInLink = 'confirmed' | 'failed' | 'other';

/** Null for every page of the app: those begin with `#/`. */
export function readSignInLink(hash: string): SignInLink | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  if (hash.startsWith('#/')) return null;
  if (params.has('error') || params.has('error_code')) return 'failed';
  if (!params.has('access_token')) return null;
  return params.get('type') === 'signup' ? 'confirmed' : 'other';
}

let arrived: SignInLink | null = null;

/** Called once, before anything is rendered. */
export function dropSignInLink(env: WorkspaceEnv): void {
  const { hash } = window.location;
  arrived = readSignInLink(hash);
  if (!arrived) return;
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  const token = new URLSearchParams(hash.slice(1)).get('access_token');
  if (token) endSession(token, env);
}

/** The browser's history may keep the address, and nobody will ever log this session out. Best effort. */
function endSession(token: string, env: WorkspaceEnv): void {
  try {
    const { url, publishableKey } = readSupabaseConfig({
      SUPABASE_URL: env.VITE_SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY: env.VITE_SUPABASE_PUBLISHABLE_KEY,
    });
    void fetch(`${url}/auth/v1/logout?scope=local`, {
      method: 'POST', headers: { apikey: publishableKey, Authorization: `Bearer ${token}` }, keepalive: true,
    }).catch(() => {});
  } catch {
    // Not set up: the page says so itself.
  }
}

/** What the sign-in page says about it, until somebody signs in. */
export function signInLink(): SignInLink | null {
  return arrived;
}

export function forgetSignInLink(): void {
  arrived = null;
}
