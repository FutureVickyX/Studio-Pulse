/** Who is signed in, in a browser and in the desktop app, which signs the page in with a one-time pass. */

import { AuthApiError } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppMessage, WorkspaceMessage } from '@studio-pulse/shared-types/embed';
import type { StudioPulseClient } from '@studio-pulse/database';

const ANA = '3f0a6f0e-0c86-4a57-9a53-1a5a4a5e8f11';
const BEN = '9b1de0c4-5f0e-4b0f-8b0a-3f1f0a7c2d22';
const WS = '0d7c1f7e-1111-4222-8333-444455556666';
const HASH = 'ab12'.repeat(14);
const pass: AppMessage = { type: 'pass', tokenHash: HASH, userId: ANA, workspaceId: WS };

let hear: ((message: AppMessage) => void) | null;
let told: WorkspaceMessage['type'][];
let stored: Map<string, string>;

async function load(embedded: boolean) {
  vi.resetModules();
  vi.doMock('../../../apps/web/src/lib/embed', () => ({
    embedded,
    tellApp: (message: WorkspaceMessage) => told.push(message.type),
    onAppMessage: (handle: (message: AppMessage) => void) => {
      hear = handle;
      return () => { hear = null; };
    },
  }));
  return import('../../../apps/web/src/lib/desktopSession');
}

type Listener = (event: string, session: unknown) => void;
const flush = () => new Promise((resolve) => setTimeout(resolve));

/**
 * An Auth client holding `user`'s session, which like the real one tells a new listener about it.
 * `exchanged`: whose session a pass gives, or why it gives none.
 */
async function watch(embedded: boolean, user: string | null, exchanged: string | 'refused' | 'offline' = 'refused') {
  const { watchSession } = await load(embedded);
  let current = user;
  let listener: Listener | null = null;
  const calls: unknown[] = [];
  const as = (id: string | null) => (id ? { user: { id } } : null);
  const emit = (event: string) => listener?.(event, as(current));
  const client = {
    auth: {
      getSession: async () => ({ data: { session: as(current) }, error: null }),
      verifyOtp: async (params: unknown) => {
        calls.push(params);
        await flush();
        if (exchanged === 'offline') throw new TypeError('Failed to fetch');
        if (exchanged === 'refused') return { data: { user: null, session: null }, error: new AuthApiError('expired', 403, 'otp_expired') };
        current = exchanged;
        emit('SIGNED_IN');
        return { data: { session: as(current) }, error: null };
      },
      signOut: async (options: unknown) => {
        calls.push(options);
        current = null;
        emit('SIGNED_OUT');
        return { error: null };
      },
      onAuthStateChange: (callback: Listener) => {
        listener = callback;
        void Promise.resolve().then(() => emit('INITIAL_SESSION'));
        return { data: { subscription: { unsubscribe: () => { listener = null; } } } };
      },
    },
  } as unknown as StudioPulseClient;
  const shown: (string | null)[] = [];
  const stop = watchSession(client, (now) => shown.push(now?.user.id ?? null));
  await flush();
  return { shown, calls, stop, emit, become: (id: string | null) => { current = id; } };
}

beforeEach(() => {
  hear = null;
  told = [];
  stored = new Map();
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) } });
});
afterEach(() => {
  vi.doUnmock('../../../apps/web/src/lib/embed');
  vi.unstubAllGlobals();
});

describe('in a browser', () => {
  it('says who is signed in at once and follows every change until stopped', async () => {
    const at = await watch(false, BEN);
    expect(new Set(at.shown)).toEqual(new Set([BEN]));
    at.become(null);
    at.emit('SIGNED_OUT');
    expect(at.shown.at(-1)).toBeNull();
    const seen = at.shown.length;
    at.stop();
    at.emit('SIGNED_IN');
    expect(at.shown).toHaveLength(seen);
    expect(told).toEqual([]);
  });
});

describe('in the app', () => {
  it('asks for a pass, and shows nothing until it was used', async () => {
    const at = await watch(true, null, ANA);
    expect(told).toEqual(['ready']);
    expect(at.shown).toEqual([]);
    hear?.(pass);
    await Promise.resolve();
    expect(at.shown).toEqual([]);
    await flush();
    await flush();
    expect(at.calls).toEqual([{ token_hash: HASH, type: 'email' }]);
    expect(new Set(at.shown)).toEqual(new Set([ANA]));
    expect(told).toEqual(['ready', 'opened']);
    // The workspace chosen in the app opens. The pass itself is kept nowhere.
    expect([...stored]).toEqual([[`studio-pulse:workspace:${ANA}`, WS]]);
  });

  it('without a workspace chosen in the app, keeps the one open before', async () => {
    await watch(true, null, ANA);
    hear?.({ ...pass, workspaceId: null });
    await flush();
    await flush();
    expect(told).toEqual(['ready', 'opened']);
    expect([...stored]).toEqual([]);
  });

  it.each(['refused', 'offline'] as const)('%s: nobody is signed in, and the app hears it', async (why) => {
    const at = await watch(true, null, why);
    hear?.(pass);
    await flush();
    await flush();
    expect(at.shown).toEqual([null]);
    expect(told).toEqual(['ready', 'closed']);
  });

  it('a pass that turns out to be someone else’s is not used', async () => {
    const at = await watch(true, null, BEN);
    hear?.(pass);
    await flush();
    await flush();
    expect(at.shown).toEqual([null]);
    expect(at.calls).toContainEqual({ scope: 'local' });
    expect(told).toEqual(['ready', 'closed']);
    expect([...stored]).toEqual([]);
  });

  it('one pass at a time', async () => {
    const at = await watch(true, null, ANA);
    hear?.(pass);
    hear?.(pass);
    await flush();
    await flush();
    expect(at.calls).toHaveLength(1);
  });

  it('a session that ends is reported once', async () => {
    const at = await watch(true, null, ANA);
    hear?.(pass);
    await flush();
    await flush();
    at.emit('TOKEN_REFRESHED');
    at.become(null);
    at.emit('SIGNED_OUT');
    at.emit('SIGNED_OUT');
    expect(at.shown.at(-1)).toBeNull();
    expect(told).toEqual(['ready', 'opened', 'closed']);
  });

  it('stopped before the pass is used, it reports nothing', async () => {
    const at = await watch(true, null, ANA);
    hear?.(pass);
    at.stop();
    await flush();
    await flush();
    expect(at.shown).toEqual([]);
    expect(told).toEqual(['ready']);
    expect(hear).toBeNull();
  });
});
