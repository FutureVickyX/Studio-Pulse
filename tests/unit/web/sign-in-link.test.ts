import { describe, expect, it, vi } from 'vitest';

import { dropSignInLink, readSignInLink } from '../../../apps/web/src/lib/signInLink';
import { setUpClient } from '../../../apps/web/src/lib/supabase';

const session = 'access_token=a.b.c&refresh_token=r&expires_in=3600&token_type=bearer';

describe('links that carry a session', () => {
  it('never sign anyone in: a crafted one could swap the account people work in', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('window', {
      location: { href: `https://pulse.example.com/#${session}`, hash: `#${session}` },
      localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
      addEventListener: () => {}, removeEventListener: () => {}, history: { replaceState: () => {} },
    });
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} });
    const asked = vi.fn(async () => Response.json({}, { status: 401 }));
    vi.stubGlobal('fetch', asked);
    try {
      const setup = setUpClient({ VITE_SUPABASE_URL: 'https://example.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test' });
      if (!setup.ok) throw new Error('not set up');
      expect((await setup.client.auth.getSession()).data.session).toBeNull();
      expect(asked).not.toHaveBeenCalled();
      expect(storage.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('end that session, so the address in the browser’s history opens nothing later', () => {
    const asked = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(new Response(null, { status: 204 })));
    const left = vi.fn();
    vi.stubGlobal('fetch', asked);
    const arrive = (hash: string, env = { VITE_SUPABASE_URL: 'https://example.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test' }) => {
      vi.stubGlobal('window', { location: { hash, pathname: '/', search: '' }, history: { replaceState: left } });
      dropSignInLink(env);
    };
    try {
      arrive(`#${session}&type=signup`);
      expect(left).toHaveBeenCalledWith(null, '', '/');
      expect(asked).toHaveBeenCalledTimes(1);
      const [url, init] = asked.mock.calls[0]!;
      expect(url).toBe('https://example.supabase.co/auth/v1/logout?scope=local');
      expect(init).toMatchObject({ method: 'POST', headers: { apikey: 'sb_publishable_test', Authorization: 'Bearer a.b.c' } });
      // Nothing to end, or nobody to ask.
      arrive('#error=access_denied&error_code=otp_expired');
      arrive('#/tasks');
      arrive(`#${session}`, { VITE_SUPABASE_URL: '', VITE_SUPABASE_PUBLISHABLE_KEY: '' });
      expect(asked).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('are recognised, so they leave the address and the page can say what happened', () => {
    expect(readSignInLink(`#${session}&type=signup`)).toBe('confirmed');
    expect(readSignInLink(`#${session}&type=recovery`)).toBe('other');
    expect(readSignInLink(`#${session}`)).toBe('other');
    expect(readSignInLink('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid')).toBe('failed');
  });

  it('leave the pages of the app alone', () => {
    for (const hash of ['', '#', '#/', '#/tasks?task=1', '#/r/access_token=1', '#/notes/error=1', '#type=signup']) expect(readSignInLink(hash)).toBeNull();
  });
});
