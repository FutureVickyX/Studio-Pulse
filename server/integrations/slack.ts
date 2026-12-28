/** Slack Web API. https://docs.slack.dev/authentication/installing-with-oauth */

import { basicAuth, isObject, readGrant, request, text } from './request';
import type { Grant } from './request';
import { ProviderError } from './services';
import type { AppCredentials, ProviderFailure } from './services';

/** Post to public channels and to people, and list public channels to choose from. Nothing is read. */
export const SLACK_SCOPES = ['chat:write', 'chat:write.public', 'channels:read'] as const;

const API = 'https://slack.com/api';

const FAILURES: Readonly<Record<string, ProviderFailure>> = {
  invalid_auth: 'auth',
  not_authed: 'auth',
  token_expired: 'auth',
  token_revoked: 'auth',
  account_inactive: 'auth',
  org_login_required: 'auth',
  invalid_refresh_token: 'auth',
  missing_scope: 'scope',
  rate_limited: 'retry',
  service_unavailable: 'retry',
  internal_error: 'retry',
  fatal_error: 'retry',
  request_timeout: 'retry',
  team_added_to_org: 'retry',
};

type Init = Parameters<typeof request>[2];

async function call(fetcher: typeof fetch, method: string, init: Init, now: number) {
  const { status, retryAfter, body } = await request(fetcher, `${API}/${method}`, init, now);
  if (status === 429) throw new ProviderError('retry', 'rate_limited', retryAfter);
  if (status >= 500) throw new ProviderError('retry', 'provider_unavailable', retryAfter);
  if (body.ok === true) return body;
  const code = body.error === 'ratelimited' ? 'rate_limited' : (text(body.error) ?? 'invalid_response');
  // Slack's own code is a short identifier; anything else is not repeated.
  throw new ProviderError(FAILURES[code] ?? 'rejected', /^[a-z_]{1,40}$/.test(code) ? code : 'rejected', retryAfter);
}

export function slackAuthorizeUrl(app: AppCredentials, redirectUri: string, state: string): string {
  const query = new URLSearchParams({
    client_id: app.id,
    scope: SLACK_SCOPES.join(','),
    redirect_uri: redirectUri,
    state,
  });
  return `https://slack.com/oauth/v2/authorize?${query}`;
}

export interface SlackInstall extends Grant {
  teamId: string;
  teamName: string | null;
}

export async function exchangeSlackCode(
  fetcher: typeof fetch,
  app: AppCredentials,
  code: string,
  redirectUri: string,
  now: number,
): Promise<SlackInstall> {
  const body = await call(
    fetcher,
    'oauth.v2.access',
    { method: 'POST', headers: { Authorization: basicAuth(app) }, form: { code, redirect_uri: redirectUri } },
    now,
  );
  const team = isObject(body.team) ? body.team : {};
  const teamId = text(team.id);
  // An install for a whole Enterprise organisation has no team to post to.
  if (!teamId || body.token_type !== 'bot') throw new ProviderError('rejected', 'unsupported_install');
  return { ...readGrant(body, now), teamId, teamName: text(team.name) };
}

export async function refreshSlackToken(
  fetcher: typeof fetch,
  app: AppCredentials,
  refreshToken: string,
  now: number,
): Promise<Grant> {
  const body = await call(
    fetcher,
    'oauth.v2.access',
    {
      method: 'POST',
      headers: { Authorization: basicAuth(app) },
      form: { grant_type: 'refresh_token', refresh_token: refreshToken },
    },
    now,
  );
  return readGrant(body, now);
}

export async function revokeSlackToken(fetcher: typeof fetch, accessToken: string, now: number): Promise<void> {
  try {
    await call(fetcher, 'auth.revoke', { headers: { Authorization: `Bearer ${accessToken}` } }, now);
  } catch (error) {
    // A token Slack no longer accepts is what was wanted.
    if (!(error instanceof ProviderError && error.reason === 'auth')) throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// Sign in with Slack: proves which Slack account is the member's own
// ---------------------------------------------------------------------------------------------

export function slackSignInUrl(app: AppCredentials, redirectUri: string, state: string, nonce: string, teamId: string | null): string {
  const query = new URLSearchParams({
    response_type: 'code',
    scope: 'openid',
    client_id: app.id,
    redirect_uri: redirectUri,
    state,
    nonce,
    ...(teamId ? { team: teamId } : {}),
  });
  return `https://slack.com/openid/connect/authorize?${query}`;
}

function readIdToken(token: string): Record<string, unknown> {
  try {
    const payload = token.split('.')[1] ?? '';
    const bytes = Uint8Array.from(atob(payload.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * The ID token arrives straight from Slack over TLS in answer to our client secret, which is why
 * its signature needs no separate check (OpenID Connect Core 3.1.3.7). Every claim is checked.
 */
export async function exchangeSlackSignIn(
  fetcher: typeof fetch,
  app: AppCredentials,
  input: { code: string; redirectUri: string; nonce: string },
  now: number,
): Promise<{ userId: string; teamId: string }> {
  const body = await call(
    fetcher,
    'openid.connect.token',
    {
      method: 'POST',
      form: {
        grant_type: 'authorization_code',
        code: input.code,
        redirect_uri: input.redirectUri,
        client_id: app.id,
        client_secret: app.secret,
      },
    },
    now,
  );
  const claims = readIdToken(text(body.id_token) ?? '');
  const userId = text(claims['https://slack.com/user_id']);
  const teamId = text(claims['https://slack.com/team_id']);
  const valid =
    claims.iss === 'https://slack.com' &&
    claims.aud === app.id &&
    claims.nonce === input.nonce &&
    typeof claims.exp === 'number' &&
    claims.exp * 1000 > now;
  if (!valid || !userId || !teamId) throw new ProviderError('rejected', 'invalid_identity');
  return { userId, teamId };
}

// ---------------------------------------------------------------------------------------------
// Channels and messages
// ---------------------------------------------------------------------------------------------

export interface SlackChannel {
  id: string;
  name: string;
}

const CHANNEL_PAGES = 5;

/** Public channels by name. `more` when the workspace has more than are listed. */
export async function listSlackChannels(
  fetcher: typeof fetch,
  accessToken: string,
  now: number,
): Promise<{ channels: SlackChannel[]; more: boolean }> {
  const channels: SlackChannel[] = [];
  let cursor = '';
  for (let page = 0; page < CHANNEL_PAGES; page += 1) {
    const query = new URLSearchParams({ types: 'public_channel', exclude_archived: 'true', limit: '999' });
    if (cursor) query.set('cursor', cursor);
    const body = await call(
      fetcher,
      `conversations.list?${query}`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
      now,
    );
    for (const row of Array.isArray(body.channels) ? body.channels : []) {
      if (!isObject(row)) continue;
      const id = text(row.id);
      const name = text(row.name);
      if (id && name && /^[CG][A-Z0-9]{2,30}$/.test(id)) channels.push({ id, name: name.slice(0, 100) });
    }
    cursor = (isObject(body.response_metadata) && text(body.response_metadata.next_cursor)) || '';
    if (!cursor) break;
  }
  channels.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  return { channels, more: cursor !== '' };
}

/** `channel` is a channel's ID, or a person's ID for a direct message. */
export async function postSlackMessage(
  fetcher: typeof fetch,
  accessToken: string,
  channel: string,
  message: string,
  now: number,
): Promise<void> {
  await call(
    fetcher,
    'chat.postMessage',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
      // `text` was escaped; `parse: none` keeps Slack from turning words in it into mentions.
      json: { channel, text: message, parse: 'none', unfurl_links: false, unfurl_media: false },
    },
    now,
  );
}
