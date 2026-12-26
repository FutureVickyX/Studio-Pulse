/**
 * Runs the real Edge function code against the real SQL. Only the outside world is replaced:
 * Slack, Google and Figma answer from memory, and webhooks reach a receiver that records them.
 * Passing here is mocked verification of those providers, not a live test.
 */

import { vi } from 'vitest';

import type { StudioPulseClient } from '@studio-pulse/database';

import { FUNCTIONS } from '../../../packages/database/src/schema';
import { createIntegrationApi } from '../../../server/integrations/api';
import { createSealer } from '../../../server/integrations/crypto';
import type { Connection, Network } from '../../../server/integrations/network';
import type { Services } from '../../../server/integrations/services';
import { createIntegrationWorker } from '../../../server/integrations/worker';
import type { SupabaseTestDb, TestUser } from '../supabase/harness';

export const WEB_URL = 'https://studio.example/';
export const WORKER_KEY = 'a'.repeat(64);
export const KEY_A = btoa('A'.repeat(32));
export const KEY_B = btoa('B'.repeat(32));

/** supabase-js with the service role, over the test database. */
function serviceClient(db: () => SupabaseTestDb): StudioPulseClient {
  const client = {
    async rpc(name: keyof typeof FUNCTIONS, args: Record<string, unknown> = {}) {
      const types = FUNCTIONS[name].args as Record<string, { type: string }>;
      const given = Object.entries(args).filter(([, value]) => value !== undefined);
      const sql = `select public.${name}(${given.map(([key], i) => `${key} => $${i + 1}::${types[key]?.type}`).join(', ')}) as result`;
      const outcome = await db().query<{ result: unknown }>('service', sql, given.map(([, value]) => value));
      return outcome.ok ? { data: outcome.value[0]?.result ?? null, error: null } : { data: null, error: outcome.error };
    },
    from: (table: string) => ({
      select(columns: string) {
        const filters: [string, unknown][] = [];
        const query = {
          eq(column: string, value: unknown) {
            filters.push([column, value]);
            return query;
          },
          async maybeSingle() {
            const where = filters.map(([column], i) => `${column} = $${i + 1}`).join(' and ');
            const outcome = await db().query('service', `select ${columns} from public.${table} where ${where}`, filters.map(([, value]) => value));
            return outcome.ok ? { data: outcome.value[0] ?? null, error: null } : { data: null, error: outcome.error };
          },
        };
        return query;
      },
    }),
    auth: {
      async getUser(token: string) {
        const id = /^session\.([0-9a-f-]{36})$/.exec(token)?.[1];
        return { data: { user: id ? { id } : null }, error: null };
      },
    },
  };
  return client as unknown as StudioPulseClient;
}

export interface ProviderCall {
  method: string;
  url: URL;
  authorization: string | null;
  body: string;
  /** The body as a form or JSON object, whichever it is. */
  fields: Record<string, unknown>;
}
type Answer = { status?: number; headers?: Record<string, string>; json?: unknown } | Error;
type Provider = (call: ProviderCall) => Answer | undefined;

/** Answers `fetch` from the first provider that knows the address; anything else is a test error. */
export class Providers {
  readonly calls: ProviderCall[] = [];
  readonly handlers: Provider[] = [];

  on(handler: Provider): void {
    this.handlers.unshift(handler);
  }

  to(text: string): ProviderCall[] {
    return this.calls.filter((call) => call.url.href.includes(text));
  }

  readonly fetch = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const body = typeof init.body === 'string' ? init.body : '';
    const headers = new Headers(init.headers);
    const fields = headers.get('Content-Type')?.includes('json')
      ? (JSON.parse(body) as Record<string, unknown>)
      : Object.fromEntries(new URLSearchParams(body));
    const call = { method: init.method ?? 'GET', url, authorization: headers.get('Authorization'), body, fields };
    if (init.redirect !== 'error') throw new Error('provider requests must refuse redirects');
    this.calls.push(call);
    for (const handler of this.handlers) {
      const answer = handler(call);
      if (answer instanceof Error) throw answer;
      if (answer) return new Response(answer.json === undefined ? null : JSON.stringify(answer.json), { status: answer.status ?? 200, headers: answer.headers ?? {} });
    }
    throw new Error(`no fake provider answers ${call.method} ${url.origin}${url.pathname}`);
  }) as unknown as typeof fetch;
}

/** Google Calendar's documented rules for calendars and event IDs, in memory. */
export class FakeGoogle {
  readonly calendars = new Map<string, Map<string, Record<string, unknown>>>();
  readonly names = new Map<string, { summary: string; timeZone: string }>();
  accessToken = 'google-access-1';
  refreshToken = 'google-refresh-1';
  scope = 'https://www.googleapis.com/auth/calendar.app.created';
  revoked: string[] = [];
  /** Answers the next calendar request instead of the calendar. */
  next: Answer[] = [];
  private made = 0;

  /** Live events, by ID. */
  events(calendarId = [...this.calendars.keys()].at(-1) ?? ''): Record<string, unknown>[] {
    return [...(this.calendars.get(calendarId)?.values() ?? [])].filter((event) => event.status !== 'cancelled');
  }

  readonly handle: Provider = (call) => {
    if (call.url.href === 'https://oauth2.googleapis.com/token') {
      if (call.fields.client_id !== 'google-id' || call.fields.client_secret !== 'google-secret') return { status: 401, json: { error: 'invalid_client' } };
      if (call.fields.grant_type === 'refresh_token' && call.fields.refresh_token !== this.refreshToken) return { status: 400, json: { error: 'invalid_grant' } };
      return {
        json: {
          access_token: this.accessToken,
          expires_in: 3599,
          scope: this.scope,
          token_type: 'Bearer',
          ...(call.fields.grant_type === 'authorization_code' ? { refresh_token: this.refreshToken } : {}),
        },
      };
    }
    if (call.url.href === 'https://oauth2.googleapis.com/revoke') {
      this.revoked.push(String(call.fields.token));
      return { json: {} };
    }
    if (call.url.host !== 'www.googleapis.com') return undefined;
    const scripted = this.next.shift();
    if (scripted) return scripted;
    if (call.authorization !== `Bearer ${this.accessToken}`) return { status: 401, json: { error: { code: 401 } } };
    const [calendarId, part, eventId] = call.url.pathname.replace('/calendar/v3/calendars', '').split('/').slice(1).map(decodeURIComponent);
    if (!calendarId) {
      this.made += 1;
      const id = `calendar-${this.made}@group.calendar.google.com`;
      this.calendars.set(id, new Map());
      this.names.set(id, call.fields as { summary: string; timeZone: string });
      return { json: { id } };
    }
    const calendar = this.calendars.get(calendarId);
    if (!calendar) return { status: 404, json: { error: { code: 404 } } };
    if (!part) return { json: { id: calendarId } };
    if (call.method === 'POST') {
      const id = String(call.fields.id);
      if (!/^[a-v0-9]{5,1024}$/.test(id)) return { status: 400, json: { error: { code: 400 } } };
      // A deleted event keeps its ID for ever.
      if (calendar.has(id)) return { status: 409, json: { error: { code: 409, errors: [{ reason: 'duplicate' }] } } };
      calendar.set(id, call.fields);
      return { json: call.fields };
    }
    const event = calendar.get(eventId ?? '');
    if (!event) return { status: 404, json: { error: { code: 404 } } };
    if (event.status === 'cancelled') return { status: 410, json: { error: { code: 410 } } };
    if (call.method === 'DELETE') {
      event.status = 'cancelled';
      return { status: 204 };
    }
    calendar.set(eventId ?? '', call.fields);
    return { json: call.fields };
  };

  /** The member removes an event or the whole calendar in Google Calendar. */
  deleteEvent(event: Record<string, unknown> | undefined): void {
    if (event) event.status = 'cancelled';
  }
}

export interface ReceivedWebhook {
  address: string;
  host: string;
  head: string;
  headers: Record<string, string>;
  body: string;
}

/** The public internet, as webhooks see it: names, their addresses, and a receiver behind each. */
export class FakeInternet implements Network {
  readonly received: ReceivedWebhook[] = [];
  addresses: Record<string, string[]> = {};
  /** The raw answer; `null` closes the connection without one. */
  answer: string | null = 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok';

  async resolve(host: string, type: 'A' | 'AAAA'): Promise<string[]> {
    const known = this.addresses[host] ?? ['93.184.215.14'];
    return known.filter((address) => address.includes(':') === (type === 'AAAA'));
  }

  async connect(address: string, host: string): Promise<Connection> {
    const decoder = new TextDecoder();
    let sent = '';
    let answered = false;
    return {
      write: async (data) => {
        sent += decoder.decode(data);
        return data.length;
      },
      read: async (buffer) => {
        if (answered || this.answer === null) return null;
        answered = true;
        const split = sent.indexOf('\r\n\r\n');
        const head = sent.slice(0, split);
        this.received.push({
          address,
          host,
          head,
          headers: Object.fromEntries(head.split('\r\n').slice(1).map((line) => [line.slice(0, line.indexOf(':')).toLowerCase(), line.slice(line.indexOf(':') + 2)])),
          body: sent.slice(split + 4),
        });
        const bytes = new TextEncoder().encode(this.answer);
        buffer.set(bytes);
        return bytes.length;
      },
      close: () => undefined,
    };
  }
}

export interface IntegrationHarness {
  services: Services;
  providers: Providers;
  google: FakeGoogle;
  internet: FakeInternet;
  /** A request from the web app, as `user` (null: with the public key only). */
  api(user: Pick<TestUser, 'id'> | null, body: unknown): Promise<{ status: number; body: Record<string, any> }>;
  /** One scheduled run. */
  run(): Promise<Record<string, any>>;
  /** Connects a provider the way a person does, through its consent screen. */
  connect(user: TestUser, workspaceId: string, purpose: 'slack' | 'slack_link' | 'google_calendar' | 'figma'): Promise<void>;
  /** Everything the functions wrote to their log. */
  logged(): string;
}

/** An ID token as Slack sends it. Its signature is not checked (see `exchangeSlackSignIn`). */
export function slackIdToken(claims: Record<string, unknown>): string {
  const part = (value: unknown) => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${part({ alg: 'RS256' })}.${part(claims)}.signature`;
}

export async function integrationHarness(db: () => SupabaseTestDb): Promise<IntegrationHarness> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const providers = new Providers();
  const google = new FakeGoogle();
  const internet = new FakeInternet();
  providers.on(google.handle);
  let nonce = '';
  let slackUser = 'U0ALICE';
  providers.on(({ url, fields }) => {
    if (url.host !== 'slack.com') return undefined;
    switch (url.pathname) {
      case '/api/oauth.v2.access':
        return { json: { ok: true, access_token: 'xoxb-slack', token_type: 'bot', scope: 'chat:write,chat:write.public,channels:read', team: { id: 'T0STUDIO', name: 'Studio Slack' } } };
      case '/api/openid.connect.token':
        return {
          json: {
            ok: true,
            id_token: slackIdToken({
              iss: 'https://slack.com', aud: 'slack-id', nonce, exp: Date.now() / 1000 + 300,
              'https://slack.com/user_id': slackUser, 'https://slack.com/team_id': 'T0STUDIO',
            }),
          },
        };
      case '/api/chat.postMessage':
        return { json: { ok: true, channel: fields.channel } };
      default:
        return { json: { ok: true } };
    }
  });
  providers.on(({ url }) => {
    if (url.host !== 'api.figma.com') return undefined;
    if (url.pathname.startsWith('/v1/oauth/')) return { json: { access_token: 'figma-access', refresh_token: 'figma-refresh', expires_in: 7_776_000, token_type: 'bearer' } };
    return { json: { file: { name: 'Homepage', editorType: 'figma', last_touched_at: '2026-12-20T10:00:00Z', creator: { handle: 'someone' }, thumbnail_url: 'https://example.com/x' } } };
  });

  const services: Services = {
    client: serviceClient(db),
    config: {
      webUrl: WEB_URL,
      apps: {
        slack: { id: 'slack-id', secret: 'slack-secret' },
        google_calendar: { id: 'google-id', secret: 'google-secret' },
        figma: { id: 'figma-id', secret: 'figma-secret' },
      },
    },
    sealer: await createSealer(KEY_A),
    fetch: providers.fetch,
    network: internet,
    now: () => Date.now(),
  };
  await db().admin(`insert into private.automation_worker_keys (key_hash) values (sha256(convert_to($1, 'UTF8'))) on conflict do nothing`, [WORKER_KEY]);

  const handleApi = createIntegrationApi(async () => services);
  const handleWorker = createIntegrationWorker(async () => services);
  const api: IntegrationHarness['api'] = async (user, body) => {
    const response = await handleApi(
      new Request('https://project.supabase.co/functions/v1/integrations', {
        method: 'POST',
        headers: { Authorization: user ? `Bearer session.${user.id}` : 'Bearer sb_publishable_x', Origin: 'https://studio.example' },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    );
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  return {
    logged: () => log.mock.calls.flat().join('\n'),
    services,
    providers,
    google,
    internet,
    api,
    async run() {
      const response = await handleWorker(
        new Request('https://project.supabase.co/functions/v1/integration-worker', { method: 'POST', headers: { Authorization: `Bearer ${WORKER_KEY}` } }),
      );
      return (await response.json()) as Record<string, any>;
    },
    async connect(user, workspaceId, purpose) {
      const started = await api(user, { action: 'connect', workspaceId, purpose });
      if (started.status !== 200) throw new Error(JSON.stringify(started.body));
      const url = new URL(started.body.url as string);
      nonce = url.searchParams.get('nonce') ?? '';
      slackUser = `U0${user.label.replace(/[^A-Za-z0-9]/g, '').toUpperCase()}`;
      const finished = await api(user, { action: 'complete', state: url.searchParams.get('state'), code: 'code-from-provider' });
      if (finished.status !== 200) throw new Error(JSON.stringify(finished.body));
    },
  };
}
