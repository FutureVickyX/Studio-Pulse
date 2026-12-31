/**
 * Signing in to the desktop app (docs/workspace.md §3.4). The app opens `#/app/<port>/<state>/<until>`
 * here and waits at that port of the same computer, until that time (Unix seconds). Once somebody has
 * signed in, the page posts the new session there, together with the secret from the address
 * (`state`), and the app sends the tab on to `#/app/done` or `#/app/failed`.
 */

import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import type { StudioPulseClient } from '@studio-pulse/database';

export type AppSignInLink = { step: 'signIn'; port: number; state: string; until: number } | { step: 'done' } | { step: 'failed' };

/** Longer than the app ever waits (browser_sign_in.rs): an address that says more isn't from it. */
const LONGEST_WAIT_MS = 60 * 60_000;

/** Null for every other page of the website. */
export function readAppSignIn(hash: string, now: number): AppSignInLink | null {
  if (!/^#\/app(\/|$)/.test(hash)) return null;
  if (hash === '#/app/done') return { step: 'done' };
  const [, digits, state, seconds] = /^#\/app\/(\d{4,5})\/([0-9a-f]{64})\/(\d{10})$/.exec(hash) ?? [];
  const port = Number(digits), until = Number(seconds) * 1000;
  // Below 1024 are this computer's own services. Once the app has stopped waiting, any other program
  // may be behind its port: nothing is asked for, or sent there, any more.
  const usable = state !== undefined && port >= 1024 && port <= 65535 && now < until && until - now <= LONGEST_WAIT_MS;
  return usable ? { step: 'signIn', port, state, until } : { step: 'failed' };
}

export function useAppSignIn(): AppSignInLink | null {
  const [seen, setSeen] = useState(look);
  const link = readAppSignIn(seen.hash, seen.now);
  const until = link?.step === 'signIn' ? link.until : null;

  useEffect(() => {
    const onChange = () => setSeen(look());
    // Timers stop while the computer sleeps.
    const onVisible = () => {
      if (document.visibilityState === 'visible') onChange();
    };
    window.addEventListener('hashchange', onChange);
    // Coming back from the app's answer can bring this page back as it was left, with a new address.
    window.addEventListener('pageshow', onChange);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('hashchange', onChange);
      window.removeEventListener('pageshow', onChange);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  useEffect(() => {
    if (until === null) return undefined;
    const timer = window.setTimeout(() => setSeen(look()), until - seen.now);
    return () => window.clearTimeout(timer);
  }, [until, seen]);

  return link;
}

const look = () => ({ hash: window.location.hash, now: Date.now() });

/**
 * Leaves this page for the app's answer, or says that it is too late for that. A form, because its fields are in no address and so in no
 * history, and because browsers ask nobody's permission for it, as they do for a request in the
 * background to this computer.
 */
export function handOver(
  link: Extract<AppSignInLink, { step: 'signIn' }>,
  client: StudioPulseClient,
  session: Session,
  { now = Date.now(), page = document, history = window.history } = {},
): boolean {
  if (now >= link.until) {
    // Nobody will use this session, so nobody would ever end it. Best effort.
    void client.auth.signOut({ scope: 'local' }).catch(() => {});
    return false;
  }
  const form = page.createElement('form');
  form.method = 'post';
  form.action = `http://127.0.0.1:${link.port}/`;
  form.hidden = true;
  const field = (name: string, value: string) => {
    const input = page.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    return input;
  };
  form.append(field('state', link.state), field('token', session.refresh_token));
  page.body.append(form);
  // The app answers once: coming back here must not offer the form again.
  history.replaceState(null, '', '#/app/failed');
  form.submit();
  return true;
}
