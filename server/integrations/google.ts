/** Google Calendar. https://developers.google.com/workspace/calendar/api/v3/reference */

import { isObject, readGrant, request, text } from './request';
import type { Grant } from './request';
import { ProviderError } from './services';
import type { AppCredentials } from './services';

/** Only calendars this app made: a member's other calendars and events stay out of reach. */
export const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CALENDARS = 'https://www.googleapis.com/calendar/v3/calendars';

export function googleAuthorizeUrl(app: AppCredentials, redirectUri: string, state: string, challenge: string): string {
  const query = new URLSearchParams({
    client_id: app.id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GOOGLE_SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    // A refresh token arrives only with offline access and a fresh consent.
    access_type: 'offline',
    prompt: 'consent',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${query}`;
}

async function token(fetcher: typeof fetch, app: AppCredentials, form: Record<string, string>, now: number): Promise<Grant> {
  const { status, retryAfter, body } = await request(
    fetcher,
    TOKEN_URL,
    { method: 'POST', form: { ...form, client_id: app.id, client_secret: app.secret } },
    now,
  );
  if (status === 200) return readGrant(body, now);
  if (status === 429 || status >= 500) throw new ProviderError('retry', 'provider_unavailable', retryAfter);
  // invalid_client and the like are this server's settings, which the member can't fix by reconnecting.
  throw new ProviderError(body.error === 'invalid_grant' ? 'auth' : 'rejected', body.error === 'invalid_grant' ? 'invalid_grant' : 'token_refused');
}

export async function exchangeGoogleCode(
  fetcher: typeof fetch,
  app: AppCredentials,
  input: { code: string; redirectUri: string; verifier: string },
  now: number,
): Promise<Grant> {
  const grant = await token(
    fetcher,
    app,
    { grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri, code_verifier: input.verifier },
    now,
  );
  // On Google's screen a person can leave the permission unticked and still continue.
  if (!grant.scopes.split(' ').includes(GOOGLE_SCOPE)) throw new ProviderError('scope', 'missing_scope');
  if (!grant.refreshToken) throw new ProviderError('rejected', 'no_refresh_token');
  return grant;
}

export function refreshGoogleToken(fetcher: typeof fetch, app: AppCredentials, refreshToken: string, now: number): Promise<Grant> {
  return token(fetcher, app, { grant_type: 'refresh_token', refresh_token: refreshToken }, now);
}

export async function revokeGoogleToken(fetcher: typeof fetch, value: string, now: number): Promise<void> {
  const { status, retryAfter, body } = await request(
    fetcher,
    'https://oauth2.googleapis.com/revoke',
    { method: 'POST', form: { token: value } },
    now,
  );
  // invalid_token: already revoked or expired, which is what was wanted.
  if (status === 200 || body.error === 'invalid_token') return;
  throw new ProviderError('retry', 'provider_unavailable', retryAfter);
}

/** The machine-readable reasons in Google's error body. */
function reasons(body: Record<string, unknown>): string[] {
  const error = isObject(body.error) ? body.error : {};
  const listed = [...(Array.isArray(error.errors) ? error.errors : []), ...(Array.isArray(error.details) ? error.details : [])];
  return listed.flatMap((entry) => (isObject(entry) && typeof entry.reason === 'string' ? [entry.reason] : []));
}

async function calendarRequest(
  fetcher: typeof fetch,
  accessToken: string,
  method: string,
  path: string,
  json: unknown,
  now: number,
): Promise<Record<string, unknown>> {
  const { status, retryAfter, body } = await request(
    fetcher,
    CALENDARS + path,
    { method, headers: { Authorization: `Bearer ${accessToken}` }, ...(json === undefined ? {} : { json }) },
    now,
  );
  if (status >= 200 && status < 300) return body;
  const why = reasons(body);
  if (status === 401) throw new ProviderError('auth', 'unauthorized');
  if (status === 404 || status === 410) throw new ProviderError('not_found', 'not_found');
  if (status === 409) throw new ProviderError('conflict', 'conflict');
  if (status === 403 && why.some((reason) => reason === 'insufficientPermissions' || reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT')) {
    throw new ProviderError('scope', 'missing_scope');
  }
  if (status === 429 || status >= 500 || (status === 403 && why.some((reason) => /limitExceeded|quotaExceeded/i.test(reason)))) {
    throw new ProviderError('retry', status >= 500 ? 'provider_unavailable' : 'rate_limited', retryAfter);
  }
  // 400 is about what was sent. Everything else that ends up here is about this server's Google app.
  throw new ProviderError('rejected', status === 400 ? 'invalid_request' : 'rejected');
}

/** A task's or milestone's date, as an event that lasts the whole day. */
export interface CalendarEvent {
  id: string;
  title: string;
  description: string;
  /** `YYYY-MM-DD`. */
  day: string;
  nextDay: string;
  url: string;
  source: string;
}

function eventBody(event: CalendarEvent) {
  return {
    id: event.id,
    status: 'confirmed',
    summary: event.title,
    description: event.description,
    // All day, with no time zone: the deadline stays on its date wherever the member is.
    start: { date: event.day },
    end: { date: event.nextDay },
    // A deadline doesn't make its owner busy, and Studio Pulse already sends the reminders.
    transparency: 'transparent',
    reminders: { useDefault: false },
    source: { title: 'Studio Pulse', url: event.url },
    extendedProperties: { private: { studioPulse: event.source } },
  };
}

export interface CalendarApi {
  exists(calendarId: string): Promise<boolean>;
  create(name: string, timeZone: string): Promise<string>;
  insertEvent(calendarId: string, event: CalendarEvent): Promise<void>;
  /** Replaces the event. Throws `not_found` when it was deleted in Google. */
  updateEvent(calendarId: string, event: CalendarEvent): Promise<void>;
  deleteEvent(calendarId: string, eventId: string): Promise<void>;
}

/** `call` supplies a working access token for each request. */
export function createCalendarApi(
  fetcher: typeof fetch,
  now: () => number,
  call: <T>(run: (accessToken: string) => Promise<T>) => Promise<T>,
): CalendarApi {
  const send = (method: string, path: string, json?: unknown) =>
    call((accessToken) => calendarRequest(fetcher, accessToken, method, path, json, now()));
  const events = (calendarId: string) => `/${encodeURIComponent(calendarId)}/events`;
  // `sendUpdates=none`: these events have no guests, and nobody should be mailed about them.
  const event = (calendarId: string, id: string) => `${events(calendarId)}/${encodeURIComponent(id)}?sendUpdates=none`;
  return {
    async exists(calendarId) {
      try {
        await send('GET', `/${encodeURIComponent(calendarId)}`);
        return true;
      } catch (error) {
        if (error instanceof ProviderError && error.reason === 'not_found') return false;
        throw error;
      }
    },
    async create(name, timeZone) {
      const id = text((await send('POST', '', { summary: name, timeZone })).id);
      if (!id) throw new ProviderError('retry', 'invalid_response');
      return id;
    },
    async insertEvent(calendarId, value) {
      await send('POST', `${events(calendarId)}?sendUpdates=none`, eventBody(value));
    },
    async updateEvent(calendarId, value) {
      const updated = await send('PUT', event(calendarId, value.id), eventBody(value));
      // Google may answer an update of a deleted event with the event still cancelled.
      if (updated.status === 'cancelled') throw new ProviderError('not_found', 'not_found');
    },
    async deleteEvent(calendarId, id) {
      try {
        await send('DELETE', event(calendarId, id));
      } catch (error) {
        // Already deleted, here or in Google.
        if (!(error instanceof ProviderError && error.reason === 'not_found')) throw error;
      }
    },
  };
}
