/**
 * The workspace's single Supabase client: the publishable key plus the signed-in user's session,
 * so every request is checked by Row Level Security. Built only through @studio-pulse/database,
 * which refuses secret / service-role keys (and so does the build, see vite.config.ts).
 */

import { SupabaseConfigError, createStudioPulseClient, readSupabaseConfig } from '@studio-pulse/database';
import type { StudioPulseClient } from '@studio-pulse/database';

import { embedded } from './embed';

export type ClientSetup = { ok: true; client: StudioPulseClient } | { ok: false };

export interface WorkspaceEnv {
  readonly VITE_SUPABASE_URL?: string | undefined;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string | undefined;
}

/** Why the build cannot talk to Supabase, for the person who deploys it (apps/web/README.md). */
function describeConfigError(error: unknown): string {
  if (error instanceof SupabaseConfigError) {
    switch (error.code) {
      case 'missing':
        return 'This build has no Supabase project configured (VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY).';
      case 'invalidUrl':
        return 'The configured Supabase URL is not valid.';
      case 'invalidKey':
        return 'The configured key is not a Supabase publishable key.';
      case 'secretKey':
        return 'The configured key is a secret key. The workspace only accepts the publishable key.';
    }
  }
  return 'The Supabase configuration could not be read.';
}

/** The page only says it isn't set up; the reason (never a value) goes to the browser's console. */
function refuse(error: unknown): ClientSetup {
  console.error(`Studio Pulse: ${describeConfigError(error)}`);
  return { ok: false };
}

export function setUpClient(env: WorkspaceEnv): ClientSetup {
  try {
    const config = readSupabaseConfig({
      SUPABASE_URL: env.VITE_SUPABASE_URL,
      SUPABASE_PUBLISHABLE_KEY: env.VITE_SUPABASE_PUBLISHABLE_KEY,
    });
    // A browser keeps the session across reloads and refreshes it in the background. In the desktop app
    // it is kept in memory only: the app signs in again each time, so logging out there leaves nothing
    // here. A session in the address is never used (lib/signInLink.ts).
    return {
      ok: true,
      client: createStudioPulseClient(config, embedded
        ? { persistSession: false, autoRefreshToken: true, detectSessionInUrl: false, storage: memoryStorage() }
        : { persistSession: true, detectSessionInUrl: false }),
    };
  } catch (error) {
    return refuse(error);
  }
}

/**
 * A client for the public client-report page and for signing in to the desktop app: the publishable
 * key, and nothing read from or written to the browser. So a share link is opened as the anonymous
 * role even in a browser that is signed in to the workspace, and the viewer's identity never travels
 * with the request.
 */
export function setUpPublicClient(env: WorkspaceEnv): ClientSetup {
  try {
    const config = readSupabaseConfig({
      SUPABASE_URL: env.VITE_SUPABASE_URL,
      SUPABASE_PUBLISHABLE_KEY: env.VITE_SUPABASE_PUBLISHABLE_KEY,
    });
    return {
      ok: true,
      client: createStudioPulseClient(config, { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storage: memoryStorage() }),
    };
  } catch (error) {
    return refuse(error);
  }
}

/** Storage that forgets everything: nothing is written to the browser. */
function memoryStorage(): { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void } {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}
