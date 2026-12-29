/**
 * The `workspace-session` function: who may have a sign-in pass, for which account, and what is
 * (and isn't) in the answers and the log. Runs the real supabase-js client against a stand-in for
 * the project's Auth server.
 */

import { createClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionApi } from '../../../server/session/api';

const USER = '3f0a6f0e-0c86-4a57-9a53-1a5a4a5e8f11';
const OTHER = '9b1de0c4-5f0e-4b0f-8b0a-3f1f0a7c2d22';
const EMAIL = 'member@example.com';
const HASH = 'ab12'.repeat(14);
const NOW = 1_798_000_000;

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function accessToken(claims: Record<string, unknown> = {}): string {
  return `${encode({ alg: 'ES256', typ: 'JWT' })}.${encode({
    sub: USER, role: 'authenticated', aal: 'aal1', is_anonymous: false, amr: [{ method: 'password', timestamp: NOW }], ...claims,
  })}.c2lnbmF0dXJl`;
}

interface Call { method: string; path: string; authorization: string | null; body: unknown }
let calls: Call[] = [];
let logged: string[] = [];
let user: Record<string, unknown> | null;
let userStatus: number;
let link: { status: number; body: Record<string, unknown> };

beforeEach(() => {
  calls = [];
  logged = [];
  user = { id: USER, aud: 'authenticated', email: EMAIL, email_confirmed_at: '2026-11-01T00:00:00Z', is_anonymous: false };
  userStatus = 200;
  link = {
    status: 200,
    body: {
      id: USER, email: EMAIL, action_link: 'https://ref.example/verify?token=SECRETLINK', email_otp: '918273', hashed_token: HASH,
      redirect_to: 'https://app.example', verification_type: 'magiclink',
    },
  };
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => void logged.push(parts.map(String).join(' ')));
  }
});
afterEach(() => vi.restoreAllMocks());

const authServer: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const headers = new Headers(init?.headers);
  calls.push({
    method: init?.method ?? 'GET', path: url.pathname, authorization: headers.get('Authorization'),
    body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
  });
  if (url.pathname === '/auth/v1/user') {
    if (userStatus === 0) throw new TypeError('fetch failed');
    return userStatus === 200
      ? Response.json(user)
      : Response.json({ code: 'session_not_found', msg: 'Session from session_id claim in JWT does not exist' }, { status: userStatus });
  }
  if (url.pathname === '/auth/v1/admin/generate_link') return Response.json(link.body, { status: link.status });
  throw new Error(`unexpected request ${url.pathname}`);
};

const client = () =>
  createClient('https://ref.example', 'server-key', {
    auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: authServer },
  });

function ask(token: string | null = accessToken(), init: RequestInit = {}, connect: () => ReturnType<typeof client> | null = client) {
  return createSessionApi(connect)(
    new Request('https://ref.example/functions/v1/workspace-session', {
      method: 'POST', ...init, headers: { ...(token === null ? {} : { Authorization: `Bearer ${token}` }), ...init.headers },
    }),
  );
}
const code = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;
const minted = () => calls.filter((call) => call.path.endsWith('/generate_link'));

describe('a pass for the person asking', () => {
  it('is one-time, for their own account, and nothing else comes with it', async () => {
    const response = await ask();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ tokenHash: HASH, userId: USER });
    expect(calls).toEqual([
      { method: 'GET', path: '/auth/v1/user', authorization: `Bearer ${accessToken()}`, body: null },
      { method: 'POST', path: '/auth/v1/admin/generate_link', authorization: 'Bearer server-key', body: { type: 'magiclink', email: EMAIL } },
    ]);
  });

  it('takes nothing from the request itself', async () => {
    const response = await ask(accessToken(), {
      body: JSON.stringify({ email: 'victim@example.com', userId: OTHER, type: 'recovery' }), headers: { 'Content-Type': 'application/json' },
    });
    expect(await response.json()).toEqual({ tokenHash: HASH, userId: USER });
    expect(minted()[0]?.body).toEqual({ type: 'magiclink', email: EMAIL });
  });

  it('is never stored on the way, and no web page may read it', async () => {
    for (const response of [await ask(), await ask(null), await ask(accessToken(), { method: 'OPTIONS' })]) {
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect([...response.headers.keys()].filter((name) => name.startsWith('access-control'))).toEqual([]);
    }
  });
});

describe('who gets none', () => {
  it('anyone without a signed-in session', async () => {
    for (const token of [null, '', 'not a token', 'one.two three']) {
      const response = await ask(token);
      expect(response.status).toBe(401);
      expect(await code(response)).toBe('session_not_found');
    }
    expect(calls).toEqual([]);
  });

  it('a session that was signed out, although its token hasn’t expired', async () => {
    userStatus = 403;
    const response = await ask();
    expect([response.status, await code(response)]).toEqual([401, 'session_not_found']);
    expect(minted()).toEqual([]);
  });

  it.each([
    ['a session that itself came from a pass', { amr: [{ method: 'otp', timestamp: NOW }] }],
    ['one from a pass, with a second factor added', { amr: [{ method: 'totp', timestamp: NOW }, { method: 'otp', timestamp: NOW }] }],
    ['one from an e-mailed link', { amr: [{ method: 'magiclink', timestamp: NOW }] }],
    ['one with no method', { amr: undefined }],
    ['one whose methods can’t be read', { amr: 'password' }],
    ['an anonymous one', { is_anonymous: true }],
    ['a token for someone else than Auth answered', { sub: OTHER }],
  ])('%s', async (_name, claims) => {
    const response = await ask(accessToken(claims));
    expect([response.status, await code(response)]).toEqual([403, 'password_sign_in_required']);
    expect(minted()).toEqual([]);
  });

  it.each([
    ['an anonymous account', { is_anonymous: true }],
    ['one without an e-mail address', { email: '' }],
    // The exchange would confirm the address: nobody may confirm one they don't own this way.
    ['one whose e-mail address isn’t confirmed', { email_confirmed_at: null }],
  ])('%s', async (_name, change) => {
    user = { ...user, ...change };
    const response = await ask();
    expect([response.status, await code(response)]).toEqual([403, 'password_sign_in_required']);
    expect(minted()).toEqual([]);
  });

  it('a password session keeps its right after a second factor', async () => {
    const response = await ask(accessToken({ aal: 'aal2', amr: [{ method: 'totp', timestamp: NOW }, { method: 'password', timestamp: NOW }] }));
    expect(response.status).toBe(200);
  });

  it('a request that isn’t a small POST', async () => {
    for (const method of ['GET', 'PUT', 'DELETE', 'OPTIONS']) {
      const response = await ask(accessToken(), { method });
      expect([response.status, await code(response)]).toEqual([405, 'method_not_allowed']);
    }
    const large = await ask(accessToken(), { headers: { 'Content-Length': '1000000' } });
    expect([large.status, await code(large)]).toEqual([413, 'too_large']);
    expect(calls).toEqual([]);
  });
});

describe('when something fails', () => {
  it('a pass for another account is never handed over', async () => {
    link.body.id = OTHER;
    const response = await ask();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: 'unavailable' } });
  });

  it('Auth being down is not a signed-out session', async () => {
    for (const status of [0, 429, 500, 503]) {
      userStatus = status;
      const response = await ask();
      expect([response.status, await code(response)]).toEqual([503, 'unavailable']);
    }
  });

  it('a refused or empty pass, or a function without its settings, says only that', async () => {
    link = { status: 500, body: { code: 'unexpected_failure', msg: 'secret detail' } };
    expect(await code(await ask())).toBe('unavailable');
    link = { status: 200, body: { id: USER } };
    expect(await code(await ask())).toBe('unavailable');
    const unset = await ask(accessToken(), {}, () => null);
    expect([unset.status, await code(unset)]).toEqual([503, 'not_configured']);
    const broken = await ask(accessToken(), {}, () => { throw new Error('secret detail'); });
    expect([broken.status, await code(broken)]).toEqual([503, 'unavailable']);
  });

  it('the log names the kind of problem, and nothing about the person or the pass', async () => {
    await ask();
    userStatus = 500;
    await ask();
    userStatus = 200;
    link.body.id = OTHER;
    await ask();
    await ask(accessToken({ amr: [] }));
    const all = logged.join('\n');
    expect(all).toContain('unavailable');
    for (const secret of [HASH, EMAIL, USER, OTHER, accessToken(), 'SECRETLINK', '918273', 'server-key']) expect(all).not.toContain(secret);
  });
});
