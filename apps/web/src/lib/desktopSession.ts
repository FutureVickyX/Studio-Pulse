/**
 * Who is signed in. In a browser that is the session kept there. In the desktop app it is the app's
 * own account: the app hands over a one-time pass (from the `workspace-session` function), which is
 * exchanged here for a session that lives only as long as this page (see `setUpClient`).
 *
 * A pass comes only from the app around the page (lib/embed.ts), never from the address, where a
 * link could sign someone in to another person's account.
 */

import type { Session } from '@supabase/supabase-js';
import type { StudioPulseClient } from '@studio-pulse/database';

import { embedded, onAppMessage, tellApp } from './embed';
import { rememberWorkspace } from './preferences';

type Show = (session: Session | null) => void;

/**
 * Tells `show` who is signed in, now and after every change (sign-in, sign-out, token refresh, a
 * refresh that finally fails). In the app it says nothing until a pass was tried. Returns how to stop.
 */
export function watchSession(client: StudioPulseClient, show: Show): () => void {
  return embedded ? watchApp(client, show) : watchBrowser(client, show);
}

function watchBrowser(client: StudioPulseClient, show: Show): () => void {
  let active = true;
  void client.auth.getSession().then(({ data }) => {
    if (active) show(data.session);
  });
  const { data } = client.auth.onAuthStateChange((_event, session) => show(session));
  return () => {
    active = false;
    data.subscription.unsubscribe();
  };
}

function watchApp(client: StudioPulseClient, show: Show): () => void {
  let active = true;
  let exchanging = false;
  let signedIn = false;
  const settle = (session: Session | null) => {
    signedIn = session !== null;
    show(session);
    tellApp({ type: session ? 'opened' : 'closed' });
  };
  const stop = onAppMessage((message) => {
    if (message.type !== 'pass' || exchanging) return;
    exchanging = true;
    // Refused, expired or offline all end the same way: nobody is signed in.
    void exchange(client, message.tokenHash, message.userId).catch(() => null).then((session) => {
      exchanging = false;
      if (!active) return;
      if (session && message.workspaceId) rememberWorkspace(session.user.id, message.workspaceId);
      settle(session);
    });
  });
  const { data } = client.auth.onAuthStateChange((_event, session) => {
    if (exchanging || !signedIn) return;
    if (session) show(session);
    else settle(null);
  });
  tellApp({ type: 'ready' });
  return () => {
    active = false;
    stop();
    data.subscription.unsubscribe();
  };
}

/** The session the pass gives, if it is this person's. */
async function exchange(client: StudioPulseClient, tokenHash: string, userId: string): Promise<Session | null> {
  const { data } = await client.auth.verifyOtp({ token_hash: tokenHash, type: 'email' });
  if (data.session?.user.id === userId) return data.session;
  if (data.session) await client.auth.signOut({ scope: 'local' });
  return null;
}
