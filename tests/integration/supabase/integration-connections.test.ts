/**
 * Phase 4B: connecting accounts. OAuth states, who may connect what, where tokens end up, refresh,
 * disconnecting, and what happens when a member leaves. The Edge function code runs against the
 * real SQL; the providers are fakes (tests/integration/support/integrations.ts).
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { createSealer } from '../../../server/integrations/crypto';
import { useConnection } from '../../../server/integrations/tokens';
import { KEY_A, KEY_B, WEB_URL, integrationHarness } from '../support/integrations';
import type { IntegrationHarness } from '../support/integrations';
import { PERMISSION_DENIED, RLS_VIOLATION, buildWorld, createProject, fails, ok, only, removeMember, setMemberRole, useDatabase } from './fixtures';
import type { World } from './fixtures';
import type { TestUser } from './harness';

const db = useDatabase();
let w: World;
let h: IntegrationHarness;

beforeEach(async () => {
  w = await buildWorld(db());
  h = await integrationHarness(db);
});

const connections = (user: TestUser, workspace: string) =>
  db().query<{ provider: string; status: string; user_id: string | null; account_label: string | null; error_code: string | null }>(
    user,
    'select provider, status, user_id, account_label, error_code from public.integration_connections where workspace_id = $1 order by provider',
    [workspace],
  );

async function start(user: TestUser, workspaceId: string, purpose: string) {
  const { status, body } = await h.api(user, { action: 'connect', workspaceId, purpose });
  expect(status, JSON.stringify(body)).toBe(200);
  const url = new URL(body.url as string);
  return { url, state: url.searchParams.get('state') ?? '' };
}

describe('starting a connection', () => {
  it('sends the member to the provider with the least access that works, and nothing secret', async () => {
    const slack = await start(w.alice, w.wsA, 'slack');
    expect(slack.url.origin + slack.url.pathname).toBe('https://slack.com/oauth/v2/authorize');
    expect(slack.url.searchParams.get('scope')).toBe('chat:write,chat:write.public,channels:read');
    expect(slack.url.searchParams.has('user_scope')).toBe(false);

    const google = await start(w.carol, w.wsA, 'google_calendar');
    expect(google.url.origin + google.url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(google.url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/calendar.app.created');
    expect(google.url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(google.url.searchParams.get('access_type')).toBe('offline');

    const figma = await start(w.carol, w.wsA, 'figma');
    expect(figma.url.searchParams.get('scope')).toBe('file_metadata:read');

    for (const { url, state } of [slack, google, figma]) {
      expect(state).toMatch(/^sp_[A-Za-z0-9_-]{43}$/);
      expect(url.searchParams.get('redirect_uri')).toBe(WEB_URL);
      expect(url.href).not.toMatch(/secret/);
    }
  });

  it('keeps only a hash of the state, and an encrypted verifier', async () => {
    const { state } = await start(w.carol, w.wsA, 'google_calendar');
    const row = only(await db().admin('select * from private.integration_authorizations where user_id = $1', [w.carol.id]));
    expect(JSON.stringify(row)).not.toContain(state);
    expect(row.state_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(String(row.secret)).toMatch(/^1\./);
  });

  it('refuses members for the workspace connection, and outsiders for any', async () => {
    for (const [user, purpose] of [[w.carol, 'slack'], [w.gina, 'slack'], [w.mallory, 'google_calendar'], [w.erin, 'figma']] as const) {
      const { status, body } = await h.api(user, { action: 'connect', workspaceId: w.wsA, purpose });
      expect(status, `${user.label} ${purpose}`).toBe(403);
      expect(body.error.code).toBe('42501');
    }
    // Their own Slack account can only be linked to a workspace that uses Slack.
    expect((await h.api(w.carol, { action: 'connect', workspaceId: w.wsA, purpose: 'slack_link' })).body.error.message).toMatch(/connect Slack/);
  });

  it('keeps at most five unfinished connections for one member', async () => {
    for (let i = 0; i < 8; i += 1) await start(w.carol, w.wsA, 'figma');
    expect(await db().admin('select 1 from private.integration_authorizations where user_id = $1', [w.carol.id])).toHaveLength(5);
  });

  it('says so when a provider has no app on this server', async () => {
    delete h.services.config.apps.figma;
    expect((await h.api(w.carol, { action: 'status' })).body.providers).toEqual(['slack', 'google_calendar']);
    const { status, body } = await h.api(w.carol, { action: 'connect', workspaceId: w.wsA, purpose: 'figma' });
    expect([status, body.error.code]).toEqual([503, 'not_configured']);
  });
});

describe('finishing a connection', () => {
  it('works once', async () => {
    const { state } = await start(w.carol, w.wsA, 'google_calendar');
    expect((await h.api(w.carol, { action: 'complete', state, code: 'c' })).body).toEqual({ purpose: 'google_calendar', workspaceId: w.wsA });
    const again = await h.api(w.carol, { action: 'complete', state, code: 'c' });
    expect([again.status, again.body.error.code]).toEqual([400, 'expired']);
    expect(h.providers.to('oauth2.googleapis.com/token')).toHaveLength(1);
  });

  it('refuses a state another member started, and uses it up', async () => {
    const { state } = await start(w.carol, w.wsA, 'google_calendar');
    // Someone tricked into opening another person's return address, or the reverse.
    expect((await h.api(w.dave, { action: 'complete', state, code: 'c' })).body.error.code).toBe('expired');
    expect((await h.api(w.carol, { action: 'complete', state, code: 'c' })).body.error.code).toBe('expired');
    expect(h.providers.calls).toHaveLength(0);
  });

  it('refuses an expired, invented or malformed state', async () => {
    const { state } = await start(w.carol, w.wsA, 'figma');
    await db().admin(`update private.integration_authorizations set expires_at = now() where user_id = $1`, [w.carol.id]);
    expect((await h.api(w.carol, { action: 'complete', state, code: 'c' })).body.error.code).toBe('expired');
    expect((await h.api(w.carol, { action: 'complete', state: `sp_${'A'.repeat(43)}`, code: 'c' })).body.error.code).toBe('expired');
    expect((await h.api(w.carol, { action: 'complete', state: 'sp_x', code: 'c' })).body.error.code).toBe('invalid_request');
    expect(h.providers.calls).toHaveLength(0);
  });

  it('proves possession with the PKCE verifier behind the challenge it sent', async () => {
    const { url, state } = await start(w.carol, w.wsA, 'google_calendar');
    await h.api(w.carol, { action: 'complete', state, code: 'c' });
    const [exchange] = h.providers.to('oauth2.googleapis.com/token');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(exchange?.fields.code_verifier))));
    const challenge = btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(challenge).toBe(url.searchParams.get('code_challenge'));
    expect(exchange?.fields.redirect_uri).toBe(WEB_URL);
  });

  it('stops when the member declined, or lost their role on the way', async () => {
    const declined = await start(w.carol, w.wsA, 'figma');
    expect((await h.api(w.carol, { action: 'complete', state: declined.state })).body.error.code).toBe('declined');

    const { state } = await start(w.bob, w.wsA, 'slack');
    ok(await setMemberRole(db(), w.alice, w.wsA, w.bob, 'member'));
    expect((await h.api(w.bob, { action: 'complete', state, code: 'c' })).status).toBe(403);
    expect(ok(await connections(w.alice, w.wsA))).toEqual([]);
  });

  it('refuses Google access without the permission it asked for', async () => {
    h.google.scope = 'openid';
    const { state } = await start(w.carol, w.wsA, 'google_calendar');
    expect((await h.api(w.carol, { action: 'complete', state, code: 'c' })).body.error.code).toBe('missing_scope');
    expect(ok(await connections(w.carol, w.wsA))).toEqual([]);
  });

  it('refuses a Slack identity from another workspace', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await db().admin(`update public.integration_connections set external_id = 'T0OTHER' where workspace_id = $1`, [w.wsA]);
    await expect(h.connect(w.carol, w.wsA, 'slack_link')).rejects.toThrow(/Slack workspace that is connected here/);
    expect(await db().admin('select 1 from public.slack_links where workspace_id = $1', [w.wsA])).toEqual([]);
  });

  it('needs a signed-in member: the public key alone does nothing', async () => {
    for (const action of ['status', 'connect', 'complete', 'disconnect', 'create_webhook']) {
      expect((await h.api(null, { action })).status, action).toBe(401);
    }
    expect((await h.api(w.carol, 'not json')).status).toBe(400);
    expect((await h.api(w.carol, { action: 'purge' })).body.error.code).toBe('invalid_request');
    expect((await h.api(w.carol, JSON.stringify({ action: 'status', padding: 'x'.repeat(20_000) }))).status).toBe(400);
  });
});

describe('who sees a connection', () => {
  it('members see that the workspace uses Slack; a personal account is its owner’s alone', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await h.connect(w.carol, w.wsA, 'google_calendar');
    expect(ok(await connections(w.dave, w.wsA)).map((row) => row.provider)).toEqual(['slack']);
    expect(ok(await connections(w.alice, w.wsA)).map((row) => row.provider)).toEqual(['slack']);
    expect(ok(await connections(w.carol, w.wsA))).toMatchObject([{ provider: 'google_calendar', status: 'active' }, { provider: 'slack', account_label: 'Studio Slack' }]);
    for (const outsider of [w.erin, w.frank, w.mallory]) expect(ok(await connections(outsider, w.wsA))).toEqual([]);
  });

  it('no client can write a connection, or read anything about its token', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    fails(await db().affected(w.alice, `update public.integration_connections set status = 'active'`), '42501', PERMISSION_DENIED);
    fails(await db().affected(w.alice, `insert into public.integration_connections (workspace_id, provider) values ($1, 'slack')`, [w.wsA]), '42501', PERMISSION_DENIED);
    for (const table of ['integration_tokens', 'integration_authorizations', 'webhook_secrets', 'integration_revocations']) {
      fails(await db().query(w.alice, `select * from private.${table}`), '42501', PERMISSION_DENIED);
    }
    const id = only(await db().admin<{ id: string }>('select id from public.integration_connections where workspace_id = $1', [w.wsA])).id;
    fails(await db().query(w.alice, 'select public.read_integration_token($1)', [id]), '42501', PERMISSION_DENIED);
    fails(await db().query(w.alice, `select public.save_integration_connection($1, $2, 'slack', 'x', '', null, 'T', 'T')`, [w.alice.id, w.wsA]), '42501', PERMISSION_DENIED);
  });

  it('stores tokens only encrypted, and never in an answer', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await h.connect(w.carol, w.wsA, 'google_calendar');
    const dump = JSON.stringify(await db().admin('select * from private.integration_tokens'));
    expect(dump).not.toMatch(/xoxb|google-access|google-refresh/);
    const { state } = await start(w.dave, w.wsA, 'figma');
    expect(JSON.stringify(await h.api(w.dave, { action: 'complete', state, code: 'c' }))).not.toMatch(/figma-access|figma-refresh/);
  });

  it('a token copied to another member’s connection does not open', async () => {
    await h.connect(w.carol, w.wsA, 'google_calendar');
    await h.connect(w.dave, w.wsA, 'google_calendar');
    await db().admin(
      `update private.integration_tokens set secret = (select secret from private.integration_tokens where user_id = $1) where user_id = $2`,
      [w.carol.id, w.dave.id],
    );
    const daves = only(await db().admin<{ id: string }>(`select id from public.integration_connections where user_id = $1`, [w.dave.id])).id;
    await expect(useConnection(h.services, daves)(async (token) => token)).rejects.toThrow('needs_reconnect');
    expect(ok(await connections(w.dave, w.wsA))).toMatchObject([{ status: 'needs_reconnect', error_code: 'unreadable' }]);
  });
});

describe('using a token', () => {
  async function googleConnection() {
    await h.connect(w.carol, w.wsA, 'google_calendar');
    return only(await db().admin<{ id: string }>(`select id from public.integration_connections where user_id = $1`, [w.carol.id])).id;
  }
  const expire = (id: string) => db().admin(`update private.integration_tokens set expires_at = now() where connection_id = $1`, [id]);

  it('refreshes one that is about to expire, and keeps the refresh token', async () => {
    const id = await googleConnection();
    await expire(id);
    h.google.accessToken = 'google-access-2';
    expect(await useConnection(h.services, id)(async (token) => token)).toBe('google-access-2');
    await expire(id);
    h.google.accessToken = 'google-access-3';
    expect(await useConnection(h.services, id)(async (token) => token)).toBe('google-access-3');
    expect(h.providers.to('oauth2.googleapis.com/token')).toHaveLength(3);
  });

  it('lets one run refresh at a time', async () => {
    const id = await googleConnection();
    await expire(id);
    await db().admin(`update private.integration_tokens set refresh_claim = gen_random_uuid(), refresh_until = now() + interval '1 minute' where connection_id = $1`, [id]);
    await expect(useConnection(h.services, id)(async (token) => token)).rejects.toMatchObject({ reason: 'retry', code: 'token_busy' });
    expect(h.providers.to('oauth2.googleapis.com/token')).toHaveLength(1);
  });

  it('marks the connection when access was withdrawn, and a new one clears it', async () => {
    const id = await googleConnection();
    await expire(id);
    h.google.refreshToken = 'another';
    await expect(useConnection(h.services, id)(async (token) => token)).rejects.toThrow('needs_reconnect');
    expect(ok(await connections(w.carol, w.wsA))).toMatchObject([{ status: 'needs_reconnect', error_code: 'refresh_failed' }]);
    // Nothing keeps asking Google with a token it refused.
    const before = h.providers.calls.length;
    await h.run();
    expect(h.providers.calls).toHaveLength(before);
    await h.connect(w.carol, w.wsA, 'google_calendar');
    expect(ok(await connections(w.carol, w.wsA))).toMatchObject([{ status: 'active', error_code: null }]);
  });

  it('keeps the connection when Google itself is down', async () => {
    const id = await googleConnection();
    await expire(id);
    h.providers.on(({ url }) => (url.pathname === '/token' ? { status: 503 } : undefined));
    await expect(useConnection(h.services, id)(async (token) => token)).rejects.toMatchObject({ reason: 'retry' });
    expect(ok(await connections(w.carol, w.wsA))).toMatchObject([{ status: 'active' }]);
  });

  it('moves to a new encryption key without anyone connecting again', async () => {
    const id = await googleConnection();
    const read = () => db().admin<{ secret: string }>('select secret from private.integration_tokens where connection_id = $1', [id]);
    const before = only(await read()).secret;
    h.services.sealer = await createSealer(KEY_B, KEY_A);
    expect(await useConnection(h.services, id)(async (token) => token)).toBe('google-access-1');
    expect(only(await read()).secret).not.toBe(before);
    h.services.sealer = await createSealer(KEY_B);
    expect(await useConnection(h.services, id)(async (token) => token)).toBe('google-access-1');
  });
});

describe('disconnecting', () => {
  it('removes the token here and withdraws it at the provider', async () => {
    await h.connect(w.carol, w.wsA, 'google_calendar');
    expect((await h.api(w.carol, { action: 'disconnect', workspaceId: w.wsA, provider: 'google_calendar' })).status).toBe(200);
    expect(h.google.revoked).toEqual(['google-refresh-1']);
    expect(await db().admin('select 1 from private.integration_tokens where user_id = $1', [w.carol.id])).toEqual([]);
    expect(await db().admin('select 1 from private.integration_revocations')).toEqual([]);
    expect(ok(await connections(w.carol, w.wsA))).toMatchObject([{ status: 'disconnected' }]);
  });

  it('tries again later when the provider can’t be reached', async () => {
    await h.connect(w.carol, w.wsA, 'google_calendar');
    h.providers.on(({ url }) => (url.pathname === '/revoke' ? new Error('offline') : undefined));
    expect((await h.api(w.carol, { action: 'disconnect', workspaceId: w.wsA, provider: 'google_calendar' })).status).toBe(200);
    expect(await db().admin(`select 1 from private.integration_revocations where user_id = $1 and run_after > now()`, [w.carol.id])).toHaveLength(1);
    h.providers.handlers.shift();
    await db().admin(`update private.integration_revocations set run_after = now()`);
    expect((await h.run()).revoked).toBe(1);
    expect(h.google.revoked).toEqual(['google-refresh-1']);
  });

  it('does not withdraw access the same person still uses in another workspace', async () => {
    await h.connect(w.gina, w.wsA, 'google_calendar');
    await h.connect(w.gina, w.wsB, 'google_calendar');
    await h.api(w.gina, { action: 'disconnect', workspaceId: w.wsA, provider: 'google_calendar' });
    expect(h.google.revoked).toEqual([]);
    expect(ok(await connections(w.gina, w.wsB))).toMatchObject([{ status: 'active' }]);
  });

  it('is for the owner of the account, or an admin for Slack', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await h.connect(w.carol, w.wsA, 'google_calendar');
    expect((await h.api(w.dave, { action: 'disconnect', workspaceId: w.wsA, provider: 'slack' })).status).toBe(403);
    expect((await h.api(w.erin, { action: 'disconnect', workspaceId: w.wsA, provider: 'slack' })).status).toBe(403);
    // An admin's request names their own calendar, never another member's.
    await h.api(w.alice, { action: 'disconnect', workspaceId: w.wsA, provider: 'google_calendar' });
    expect(ok(await connections(w.carol, w.wsA)).map((row) => row.status)).toEqual(['active', 'active']);
  });
});

describe('leaving a workspace', () => {
  it('ends the member’s own connections there, and only there', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await h.connect(w.gina, w.wsA, 'slack_link');
    await h.connect(w.gina, w.wsA, 'google_calendar');
    await h.connect(w.gina, w.wsB, 'figma');
    ok(await db().affected(w.gina, `insert into public.calendar_sync_settings (workspace_id) values ($1)`, [w.wsA]));
    ok(await removeMember(db(), w.alice, w.wsA, w.gina));
    const left = await db().admin(`select provider, workspace_id from public.integration_connections where user_id = $1`, [w.gina.id]);
    expect(left).toEqual([{ provider: 'figma', workspace_id: w.wsB }]);
    expect(await db().admin('select 1 from public.slack_links where user_id = $1', [w.gina.id])).toEqual([]);
    expect(await db().admin('select 1 from public.calendar_sync_settings where user_id = $1', [w.gina.id])).toEqual([]);
    await h.run();
    expect(h.google.revoked).toEqual(['google-refresh-1']);
    expect(ok(await connections(w.alice, w.wsA)).map((row) => row.provider)).toEqual(['slack']);
  });

  it('does not stand in the way of deleting an account or a workspace', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await h.connect(w.carol, w.wsA, 'google_calendar');
    await h.connect(w.carol, w.wsA, 'figma');
    await h.api(w.alice, { action: 'create_webhook', workspaceId: w.wsA, id: crypto.randomUUID(), name: 'All', url: 'https://hooks.example.com/x', events: ['task.created', 'task.deleted'], projectId: null });
    const project = await createProject(db(), w.alice, w.wsA);
    ok(await db().affected(w.alice, `insert into public.tasks (workspace_id, project_id, title) values ($1, $2, 'x')`, [w.wsA, project]));
    await db().deleteUser(w.carol);
    expect(await db().admin('select 1 from public.integration_connections where user_id = $1', [w.carol.id])).toEqual([]);
    ok(await db().affected(w.alice, 'delete from public.workspaces where id = $1', [w.wsA]));
    for (const table of ['public.integration_connections', 'public.webhook_endpoints', 'private.integration_tokens', 'private.integration_events', 'private.integration_deliveries']) {
      expect(await db().admin(`select 1 from ${table} where workspace_id = $1`, [w.wsA]), table).toEqual([]);
    }
  });
});

describe('personal settings', () => {
  it('belong to the member, in a workspace they are in', async () => {
    ok(await db().affected(w.carol, `insert into public.calendar_sync_settings (workspace_id, tasks) values ($1, 'all')`, [w.wsA]));
    expect(ok(await db().query(w.alice, 'select * from public.calendar_sync_settings'))).toEqual([]);
    expect(ok(await db().affected(w.alice, `update public.calendar_sync_settings set tasks = 'none'`))).toBe(0);
    fails(await db().affected(w.alice, `insert into public.calendar_sync_settings (workspace_id, user_id) values ($1, $2)`, [w.wsA, w.dave.id]), '42501', RLS_VIOLATION);
    fails(await db().affected(w.erin, `insert into public.calendar_sync_settings (workspace_id) values ($1)`, [w.wsA]), '42501', RLS_VIOLATION);
  });

  it('a Slack account is never typed in, only its kinds of message are chosen', async () => {
    await h.connect(w.alice, w.wsA, 'slack');
    await h.connect(w.carol, w.wsA, 'slack_link');
    fails(await db().affected(w.carol, `update public.slack_links set slack_user_id = 'U0BOSS'`), '42501', PERMISSION_DENIED);
    fails(await db().affected(w.dave, `insert into public.slack_links (workspace_id, user_id, slack_user_id) values ($1, $2, 'U0BOSS')`, [w.wsA, w.dave.id]), '42501', PERMISSION_DENIED);
    expect(ok(await db().affected(w.carol, `update public.slack_links set kinds = array['weekly']`))).toBe(1);
    fails(await db().affected(w.carol, `update public.slack_links set kinds = array['everything']`), '23514');
    expect(ok(await db().query(w.alice, 'select * from public.slack_links'))).toEqual([]);
  });
});
