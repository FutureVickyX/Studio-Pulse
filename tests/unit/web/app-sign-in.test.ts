/** Signing in to the desktop app on the website (docs/workspace.md §3.4). */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@supabase/supabase-js';
import type { StudioPulseClient } from '@studio-pulse/database';

import { AppSignIn } from '../../../apps/web/src/app/AppSignIn';
import { handOver, readAppSignIn } from '../../../apps/web/src/lib/appSignIn';
import { enterAccount } from '../../../apps/web/src/lib/enterAccount';
import { formatLocation, parseLocation } from '../../../apps/web/src/lib/router';

const STATE = 'ab'.repeat(32);
const NOW = 1_800_000_000_000;
const UNTIL = NOW / 1000 + 900;
const read = (hash: string, now = NOW) => readAppSignIn(hash, now);

describe('the address the app opens', () => {
  it('says which door of this computer to answer at, and the secret to answer with', () => {
    expect(read(`#/app/52011/${STATE}/${UNTIL}`)).toEqual({ step: 'signIn', port: 52011, state: STATE, until: UNTIL * 1000 });
    expect(read('#/app/done')).toEqual({ step: 'done' });
  });

  it('asks for nothing once the app has stopped waiting: another program could be behind that door by then', () => {
    const hash = `#/app/52011/${STATE}/${UNTIL}`;
    expect(read(hash, UNTIL * 1000 - 1)).toMatchObject({ step: 'signIn' });
    expect(read(hash, UNTIL * 1000)).toEqual({ step: 'failed' });
    // The app never waits for hours: it didn’t write this one.
    expect(read(hash, NOW - 3 * 3_600_000)).toEqual({ step: 'failed' });
  });

  it('is refused when any part isn’t exactly that', () => {
    const odd = ['#/app', '#/app/', '#/app/failed', `#/app/80/${STATE}/${UNTIL}`, `#/app/70000/${STATE}/${UNTIL}`, `#/app/1e4/${STATE}/${UNTIL}`, `#/app/52011@evil.example/${STATE}/${UNTIL}`,
      `#/app/52011/short/${UNTIL}`, `#/app/52011/${STATE}0/${UNTIL}`, `#/app/52011/${STATE}`, `#/app/52011/${STATE}/soon`, `#/app/52011/${STATE}/${UNTIL}/more`, `#/app/52011/${STATE.toUpperCase()}/${UNTIL}`];
    for (const hash of odd) expect(read(hash), hash).toEqual({ step: 'failed' });
  });

  it('is no other page of the website, and none of them is it', () => {
    for (const hash of ['', '#/', '#/tasks', '#/apps', `#/r/${STATE}`, '#access_token=x', 'app/done']) expect(read(hash), hash).toBeNull();
    expect(formatLocation(parseLocation('#/app/done'))).toBe(formatLocation(parseLocation('#/')));
  });
});

describe('answering the app', () => {
  function handOverAt(now: number) {
    const sent: { method: string; action: string; fields: Record<string, string> }[] = [];
    const page = {
      createElement: (tag: string) => tag === 'form'
        ? { fields: [] as { name: string; value: string }[], method: '', action: '', hidden: false, append(...inputs: { name: string; value: string }[]) { this.fields.push(...inputs); },
            submit() { sent.push({ method: this.method, action: this.action, fields: Object.fromEntries(this.fields.map(({ name, value }) => [name, value])) }); } }
        : { type: '', name: '', value: '' },
      body: { append: () => {} },
    };
    const replaceState = vi.fn(), signOut = vi.fn(async () => ({ error: null }));
    const went = handOver({ step: 'signIn', port: 52011, state: STATE, until: UNTIL * 1000 }, { auth: { signOut } } as unknown as StudioPulseClient,
      { refresh_token: 'new-refresh-token' } as Session, { now, page: page as unknown as Document, history: { replaceState } as unknown as History });
    return { went, sent, replaceState, signOut };
  }

  it('sends the new sign-in to this computer only, in the request and never in an address', () => {
    const { went, sent, replaceState, signOut } = handOverAt(NOW);
    expect(went).toBe(true);
    expect(sent).toEqual([{ method: 'post', action: 'http://127.0.0.1:52011/', fields: { state: STATE, token: 'new-refresh-token' } }]);
    // Going back must not offer a form whose answer nobody waits for any more.
    expect(replaceState).toHaveBeenCalledWith(null, '', '#/app/failed');
    expect(signOut).not.toHaveBeenCalled();
  });

  it('sends nothing when it took too long, and ends the sign-in nobody will use', () => {
    const { went, sent, signOut } = handOverAt(UNTIL * 1000);
    expect([went, sent]).toEqual([false, []]);
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
  });
});

describe('signing in and creating an account', () => {
  const session = { refresh_token: 'new-refresh-token' } as Session;
  const fields = { email: ' sam@example.com ', password: 'long enough', name: ' Sam ', returnTo: 'https://pulse.example.com' };
  function auth(data: { session: Session | null }, error: { code: string; message: string } | null = null) {
    const signInWithPassword = vi.fn(async () => ({ data, error })), signUp = vi.fn(async () => ({ data, error }));
    return { signInWithPassword, signUp, client: { auth: { signInWithPassword, signUp } } as unknown as StudioPulseClient };
  }

  it('gives the new session to whoever asked for it', async () => {
    const { client, signInWithPassword, signUp } = auth({ session });
    expect(await enterAccount(client, 'signIn', fields)).toEqual({ status: 'signedIn', session });
    expect(signInWithPassword).toHaveBeenCalledWith({ email: 'sam@example.com', password: 'long enough' });
    expect(await enterAccount(client, 'signUp', fields)).toEqual({ status: 'signedIn', session });
    expect(signUp).toHaveBeenCalledWith({ email: 'sam@example.com', password: 'long enough', options: { data: { display_name: 'Sam' }, emailRedirectTo: 'https://pulse.example.com' } });
  });

  it('waits for the address to be confirmed when a new account has no session yet', async () => {
    expect(await enterAccount(auth({ session: null }).client, 'signUp', fields)).toEqual({ status: 'checkEmail' });
  });

  it('says what went wrong, also when there is no connection', async () => {
    expect(await enterAccount(auth({ session: null }, { code: 'invalid_credentials', message: 'no' }).client, 'signIn', fields))
      .toMatchObject({ status: 'problem', problem: { message: 'That email and password don’t match an account.' } });
    const offline = { auth: { signInWithPassword: async () => { throw new TypeError('Failed to fetch'); } } } as unknown as StudioPulseClient;
    expect(await enterAccount(offline, 'signIn', fields)).toMatchObject({ status: 'problem' });
  });
});

describe('the page', () => {
  const client = {} as StudioPulseClient;
  const html = (hash: string) => renderToStaticMarkup(createElement(AppSignIn, { client, link: read(hash)! }));

  it('asks for the account and says what it is for', () => {
    const page = html(`#/app/52011/${STATE}/${UNTIL}`);
    expect(page.match(/type="password"/g)).toHaveLength(1);
    expect(page).toContain('Create account');
    expect(page).toContain('Studio Pulse app on this computer');
    expect(page).not.toContain(STATE);
  });

  it('afterwards says the app is ready, or how to try again, and asks for nothing', () => {
    expect(html('#/app/done')).toContain('close this tab');
    expect(html('#/app/failed')).toContain('Sign in');
    for (const hash of ['#/app/done', '#/app/failed']) expect(html(hash)).not.toContain('<input');
  });
});

describe('the website', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.doUnmock('../../../apps/web/src/lib/embed');
    vi.doUnmock('../../../apps/web/src/lib/signInLink');
    vi.doUnmock('../../../apps/web/src/components/notices');
  });

  const open = async (hash: string, { embedded = false, arrived = null as string | null } = {}) => {
    vi.resetModules();
    vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
    vi.stubGlobal('window', { location: { hash, origin: 'https://pulse.example.com', pathname: '/', search: '' }, addEventListener: () => {}, removeEventListener: () => {} });
    vi.doMock('../../../apps/web/src/lib/embed', () => ({ embedded, onAppMessage: () => () => {}, tellApp: () => {}, followApp: () => {} }));
    vi.doMock('../../../apps/web/src/lib/signInLink', () => ({ signInLink: () => arrived, forgetSignInLink: () => {} }));
    // They can’t be drawn outside a browser.
    vi.doMock('../../../apps/web/src/components/notices', () => ({ Notices: () => null, notify: () => {} }));
    const { App } = await import('../../../apps/web/src/app/App');
    const { SignIn } = await import('../../../apps/web/src/app/SignIn');
    return { app: () => renderToStaticMarkup(createElement(App)), signIn: () => renderToStaticMarkup(createElement(SignIn, { client: {} as StudioPulseClient })) };
  };

  it('opens the app’s page before it looks for anybody’s own sign-in, and never inside the app', async () => {
    const hash = `#/app/52011/${STATE}/${Math.floor(Date.now() / 1000) + 900}`;
    expect((await open(hash)).app()).toContain('Studio Pulse app on this computer');
    expect((await open('#/')).app()).not.toContain('Studio Pulse app on this computer');
    expect((await open(hash, { embedded: true })).app()).not.toContain('<input');
  });

  it('tells somebody whose address was just confirmed how to get back to the app', async () => {
    expect((await open('#/', { arrived: 'confirmed' })).signIn()).toContain('To use the app on your computer, choose Sign in there.');
  });
});
