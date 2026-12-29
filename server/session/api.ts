/**
 * Signs the desktop app's own workspace view in to the web app without asking for the password
 * twice. The desktop sends its access token and gets a one-time pass: the hash of a sign-in link
 * that is never e-mailed. The web app exchanges it for a session of its own, so the desktop's
 * refresh token is never shared.
 *
 * The pass is always for the account asking. Nothing in the request can choose another one.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

/** Nothing is read from the body; this only refuses to receive a large one. */
const MAX_REQUEST_LENGTH = 1024;
const PASS = /^[A-Za-z0-9_-]{32,256}$/;

type Refusal = 'method_not_allowed' | 'too_large' | 'not_configured' | 'session_not_found' | 'password_sign_in_required' | 'unavailable';
const STATUS: Readonly<Record<Refusal, number>> = {
  method_not_allowed: 405,
  too_large: 413,
  not_configured: 503,
  session_not_found: 401,
  password_sign_in_required: 403,
  unavailable: 503,
};

interface Claims {
  sub?: unknown;
  is_anonymous?: unknown;
  amr?: unknown;
}

/** What a token says. Only for a token Auth has just accepted: the signature isn't checked here. */
function readClaims(token: string): Claims {
  try {
    const payload = (token.split('.')[1] ?? '').replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
    const claims: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof claims === 'object' && claims !== null ? claims : {};
  } catch {
    return {};
  }
}

/** Whether the session began with the password. One that began with a pass says `otp`. */
function usedPassword({ amr }: Claims): boolean {
  return Array.isArray(amr) && amr.some((entry: { method?: unknown } | null) => entry?.method === 'password');
}

/** `auth` holds the server's key. */
type Services = Pick<SupabaseClient, 'auth'>;

async function mintPass({ auth }: Services, token: string): Promise<{ tokenHash: string; userId: string } | Refusal> {
  // Asks Auth, not just the signature: a session that was signed out is refused before its token expires.
  const { data, error } = await auth.getUser(token);
  const status = error?.status ?? 0;
  if (error && (status < 400 || status === 429 || status >= 500)) return 'unavailable';
  const user = data.user;
  if (!user) return 'session_not_found';

  // Only a session that began with the password gets a pass, so a pass can't be used to make more.
  const claims = readClaims(token);
  if (claims.sub !== user.id || claims.is_anonymous === true || user.is_anonymous || !usedPassword(claims)) return 'password_sign_in_required';
  // Using the pass confirms the address, so it must already be confirmed.
  if (!user.email || !user.email_confirmed_at) return 'password_sign_in_required';

  const link = await auth.admin.generateLink({ type: 'magiclink', email: user.email });
  const tokenHash = link.data.properties?.hashed_token;
  if (link.error || link.data.user.id !== user.id || typeof tokenHash !== 'string' || !PASS.test(tokenHash)) return 'unavailable';
  return { tokenHash, userId: user.id };
}

/** `connect` gives null while the function's settings are missing. */
export function createSessionApi(connect: () => Services | null) {
  return async (request: Request): Promise<Response> => {
    // No CORS headers: the desktop app asks from its own process, and no web page may.
    const headers = { 'Cache-Control': 'no-store' };
    const refuse = (code: Refusal) => {
      // The code only: never a token, a pass, an address or an account.
      console.log(JSON.stringify({ event: 'workspace_session', error: code }));
      return Response.json({ error: { code } }, { status: STATUS[code], headers });
    };
    if (request.method !== 'POST') return refuse('method_not_allowed');
    if (Number(request.headers.get('Content-Length') ?? 0) > MAX_REQUEST_LENGTH) return refuse('too_large');
    // The gateway also lets the public key through, so the person is checked here.
    const token = request.headers.get('Authorization')?.match(/^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/)?.[1];
    if (!token) return refuse('session_not_found');
    try {
      const services = connect();
      if (!services) return refuse('not_configured');
      const pass = await mintPass(services, token);
      return typeof pass === 'string' ? refuse(pass) : Response.json(pass, { headers });
    } catch {
      return refuse('unavailable');
    }
  };
}
