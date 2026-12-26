/**
 * What a signed-in member can do with integrations that needs a secret: connect an account, make a
 * webhook and its signing secret, and ask a provider something on the member's behalf. Everything
 * else is a table the web app reads and writes itself under row level security.
 */

import { INTEGRATION_EVENTS } from '@studio-pulse/database';
import { z } from 'zod';

import { createPkce, createWebhookSecret, randomBytes, sha256Hex, toBase64Url } from './crypto';
import { normalizeWebhookUrl } from './destination';
import { exchangeFigmaCode, figmaAuthorizeUrl, figmaFileKey } from './figma';
import { updateFigmaFile } from './figmaFiles';
import { exchangeGoogleCode, googleAuthorizeUrl } from './google';
import type { Grant } from './request';
import { DatabaseError, ProviderError, rpc } from './services';
import type { AppCredentials, OAuthProvider, Services } from './services';
import {
  exchangeSlackCode,
  exchangeSlackSignIn,
  listSlackChannels,
  postSlackMessage,
  slackAuthorizeUrl,
  slackSignInUrl,
} from './slack';
import { routeProblem } from './slackDelivery';
import { ConnectionError, revokeRemovedTokens, sealGrant, useConnection } from './tokens';
import { deliverWebhooks, webhookContext } from './webhooks';

const MAX_REQUEST_LENGTH = 16_384;
/** Marks an address the web app was sent back to by one of these connections. */
export const STATE_PREFIX = 'sp_';

const uuid = z.guid();
const provider = z.enum(['slack', 'google_calendar', 'figma']);

const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status') }),
  z.object({ action: z.literal('connect'), workspaceId: uuid, purpose: z.enum([...provider.options, 'slack_link']) }),
  z.object({
    action: z.literal('complete'),
    state: z.string().regex(/^sp_[A-Za-z0-9_-]{43}$/),
    /** Absent when the person declined at the provider. */
    code: z.string().min(1).max(4096).optional(),
  }),
  z.object({ action: z.literal('disconnect'), workspaceId: uuid, provider }),
  z.object({
    action: z.literal('create_webhook'),
    workspaceId: uuid,
    id: uuid,
    name: z.string().trim().min(1).max(80),
    url: z.string().max(2048),
    events: z.array(z.enum(INTEGRATION_EVENTS)).min(1).max(INTEGRATION_EVENTS.length),
    projectId: uuid.nullable(),
  }),
  z.object({ action: z.literal('rotate_webhook'), endpointId: uuid }),
  z.object({ action: z.literal('test_webhook'), endpointId: uuid }),
  z.object({ action: z.literal('slack_channels'), workspaceId: uuid }),
  z.object({ action: z.literal('test_slack'), routeId: uuid }),
  z.object({ action: z.literal('figma_details'), resourceId: uuid }),
]);
export type IntegrationRequest = z.infer<typeof requestSchema>;
type Purpose = Extract<IntegrationRequest, { action: 'connect' }>['purpose'];

const NAMES: Readonly<Record<OAuthProvider, string>> = {
  slack: 'Slack',
  google_calendar: 'Google Calendar',
  figma: 'Figma',
};

/** An answer for the person asking. The message is ours: a provider's or database's text never is. */
class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function appFor(services: Services, name: OAuthProvider): AppCredentials {
  const app = services.config.apps[name];
  if (!app) throw new RequestError(503, 'not_configured', `${NAMES[name]} isn’t set up on this server yet.`);
  return app;
}

const authorizationContext = (stateHash: string) => `authorization:${stateHash}`;

async function connect(services: Services, user: string, workspace: string, purpose: Purpose) {
  const app = appFor(services, purpose === 'slack_link' ? 'slack' : purpose);
  const state = STATE_PREFIX + toBase64Url(randomBytes(32));
  const stateHash = await sha256Hex(state);
  const { verifier, challenge } = await createPkce();
  const nonce = toBase64Url(randomBytes(32));
  // Checks that the person may connect this, before they are sent anywhere.
  await rpc(services.client, 'begin_integration_authorization', {
    p_user: user,
    p_workspace: workspace,
    p_purpose: purpose,
    p_state_hash: stateHash,
    p_secret: await services.sealer.seal(JSON.stringify({ verifier, nonce }), authorizationContext(stateHash)),
  });
  const redirectUri = services.config.webUrl;
  switch (purpose) {
    case 'slack':
      return { url: slackAuthorizeUrl(app, redirectUri, state) };
    case 'google_calendar':
      return { url: googleAuthorizeUrl(app, redirectUri, state, challenge) };
    case 'figma':
      return { url: figmaAuthorizeUrl(app, redirectUri, state, challenge) };
    case 'slack_link': {
      const { data } = await services.client
        .from('integration_connections')
        .select('external_id')
        .eq('workspace_id', workspace)
        .eq('provider', 'slack')
        .maybeSingle();
      return { url: slackSignInUrl(app, redirectUri, state, nonce, data?.external_id ?? null) };
    }
  }
}

async function complete(services: Services, user: string, state: string, code: string | undefined) {
  const stateHash = await sha256Hex(state);
  const started = (await rpc(services.client, 'take_integration_authorization', {
    p_user: user,
    p_state_hash: stateHash,
  })) as unknown as { purpose: Purpose; workspaceId: string; secret: string } | null;
  if (!started) {
    throw new RequestError(400, 'expired', 'That connection was already finished, or it took longer than ten minutes. Start it again.');
  }
  const { purpose, workspaceId } = started;
  const name = purpose === 'slack_link' ? 'slack' : purpose;
  if (code === undefined) throw new RequestError(400, 'declined', `${NAMES[name]} wasn’t connected, because the request was declined there.`);
  const app = appFor(services, name);
  const { text } = await services.sealer.open(started.secret, authorizationContext(stateHash));
  const { verifier, nonce } = JSON.parse(text) as { verifier: string; nonce: string };
  const redirectUri = services.config.webUrl;
  const now = services.now();

  const save = async (grant: Grant, account?: { id: string; label: string | null }) => {
    const owner = { provider: name, workspaceId, userId: name === 'slack' ? null : user };
    await rpc(services.client, 'save_integration_connection', {
      p_user: user,
      p_workspace: workspaceId,
      p_provider: name,
      p_secret: await sealGrant(services, owner, grant),
      p_scopes: grant.scopes.slice(0, 2000),
      p_expires_at: grant.expiresAt,
      p_external_id: account?.id ?? null,
      p_label: account?.label ?? null,
    });
  };
  switch (purpose) {
    case 'slack': {
      const install = await exchangeSlackCode(services.fetch, app, code, redirectUri, now);
      await save(install, { id: install.teamId, label: install.teamName });
      break;
    }
    case 'slack_link': {
      const account = await exchangeSlackSignIn(services.fetch, app, { code, redirectUri, nonce }, now);
      await rpc(services.client, 'link_slack_member', {
        p_user: user,
        p_workspace: workspaceId,
        p_slack_user: account.userId,
        p_team: account.teamId,
      });
      break;
    }
    case 'google_calendar':
      await save(await exchangeGoogleCode(services.fetch, app, { code, redirectUri, verifier }, now));
      break;
    case 'figma':
      await save(await exchangeFigmaCode(services.fetch, app, { code, redirectUri, verifier }, now));
      break;
  }
  return { purpose, workspaceId };
}

/** The workspace's Slack connection, for an owner or admin. */
async function slackConnection(services: Services, user: string, workspace: string) {
  const id = await rpc(services.client, 'find_integration_connection', {
    p_user: user,
    p_workspace: workspace,
    p_provider: 'slack',
  });
  if (!id) throw new RequestError(409, 'not_connected', 'Connect Slack to this workspace first.');
  return useConnection(services, id);
}

async function perform(services: Services, user: string, input: IntegrationRequest): Promise<object> {
  const { client, config, sealer } = services;
  switch (input.action) {
    case 'status':
      return { providers: Object.keys(NAMES).filter((name) => config.apps[name as OAuthProvider]) };
    case 'connect':
      return connect(services, user, input.workspaceId, input.purpose);
    case 'complete':
      return complete(services, user, input.state, input.code);
    case 'disconnect':
      await rpc(client, 'disconnect_integration', {
        p_user: user,
        p_workspace: input.workspaceId,
        p_provider: input.provider,
      });
      // The token is already gone here. Withdrawing it at the provider is tried again by the worker.
      await revokeRemovedTokens(services).catch(() => 0);
      return {};
    case 'create_webhook': {
      const url = normalizeWebhookUrl(input.url);
      if (!url) {
        throw new RequestError(400, 'invalid_url', 'Use an https address on the public internet, without a port, a password or an IP address.');
      }
      const secret = createWebhookSecret();
      await rpc(client, 'create_webhook_endpoint', {
        p_user: user,
        p_workspace: input.workspaceId,
        p_id: input.id,
        p_name: input.name,
        p_url: url,
        p_events: [...new Set(input.events)],
        p_project: input.projectId,
        p_secret: await sealer.seal(secret, webhookContext(input.id)),
      });
      return { secret };
    }
    case 'rotate_webhook': {
      const secret = createWebhookSecret();
      await rpc(client, 'rotate_webhook_secret', {
        p_user: user,
        p_endpoint: input.endpointId,
        p_secret: await sealer.seal(secret, webhookContext(input.endpointId)),
      });
      return { secret };
    }
    case 'test_webhook': {
      const delivery = await rpc(client, 'queue_webhook_test', { p_user: user, p_endpoint: input.endpointId });
      const { results } = await deliverWebhooks(services, delivery);
      const [result] = results;
      // The scheduled run may have picked it up first; its result is in the history.
      return result ? { delivered: result.outcome === 'delivered', status: result.status, error: result.error } : { delivered: null };
    }
    case 'slack_channels': {
      const call = await slackConnection(services, user, input.workspaceId);
      return call((accessToken) => listSlackChannels(services.fetch, accessToken, services.now()));
    }
    case 'test_slack': {
      const route = (await rpc(client, 'find_slack_route', { p_user: user, p_route: input.routeId })) as unknown as {
        workspaceId: string;
        channel: string;
      };
      const call = await slackConnection(services, user, route.workspaceId);
      try {
        await call((accessToken) =>
          postSlackMessage(services.fetch, accessToken, route.channel, 'Studio Pulse can post in this channel.', services.now()),
        );
      } catch (error) {
        if (!routeProblem(error)) throw error;
        throw new RequestError(409, 'channel_unavailable', 'Slack doesn’t let Studio Pulse post in this channel. It may be archived, private or restricted.');
      }
      return {};
    }
    case 'figma_details': {
      const resource = (await rpc(client, 'find_figma_resource', {
        p_user: user,
        p_resource: input.resourceId,
      })) as unknown as { url: string; connectionId: string | null };
      if (!figmaFileKey(resource.url)) throw new RequestError(400, 'not_a_file', 'This link doesn’t point to a Figma file.');
      const { connectionId } = resource;
      if (!connectionId) throw new RequestError(409, 'not_connected', 'Connect your Figma account in Settings first.');
      const saved = await updateFigmaFile(services, {
        resourceId: input.resourceId,
        connectionId,
        url: resource.url,
        call: useConnection(services, connectionId),
      });
      if (!saved) throw new RequestError(404, 'file_unavailable', 'Your Figma account can’t open this file.');
      return {};
    }
  }
}

/** The codes Studio Pulse's own functions raise, with sentences written for people. */
const DATABASE_STATUS: Readonly<Record<string, number>> = { '42501': 403, '22023': 400, '54000': 409 };

function explain(error: unknown): RequestError {
  if (error instanceof RequestError) return error;
  if (error instanceof ConnectionError) {
    return new RequestError(409, 'needs_reconnect', 'This connection stopped working. Connect it again in Settings.');
  }
  if (error instanceof ProviderError) {
    if (error.reason === 'scope') {
      return new RequestError(400, 'missing_scope', 'The permission Studio Pulse needs wasn’t given. Connect again and allow it.');
    }
    if (error.reason === 'retry') return new RequestError(502, 'provider_unavailable', 'The other service isn’t answering right now. Try again in a minute.');
    if (error.code === 'unsupported_install') {
      return new RequestError(400, 'unsupported_install', 'Install Studio Pulse in one Slack workspace, not in the whole organization.');
    }
    return new RequestError(502, 'provider_refused', 'The other service refused the request. Start again, and check its setup if that doesn’t help.');
  }
  if (error instanceof DatabaseError) {
    const status = DATABASE_STATUS[error.code ?? ''];
    if (status) return new RequestError(status, error.code ?? '', error.message);
    if (error.code === '23505') return new RequestError(409, '23505', 'That already exists.');
    // A check or foreign key: something in the request doesn't fit the workspace.
    if (error.code?.startsWith('23')) return new RequestError(400, 'invalid_request', 'Studio Pulse couldn’t save that. Check it and try again.');
  }
  return new RequestError(500, 'unexpected', 'Something went wrong. Try again in a minute.');
}

export function createIntegrationApi(connectServices: () => Promise<Services | null>) {
  return async (request: Request): Promise<Response> => {
    const services = await connectServices().catch(() => null);
    const headers = {
      'Cache-Control': 'no-store',
      Vary: 'Origin',
      // Without its settings the function has nothing to protect, and "not set up" must be readable.
      'Access-Control-Allow-Origin': services ? new URL(services.config.webUrl).origin : '*',
      'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Max-Age': '600',
    };
    const refuse = ({ status, code, message }: RequestError) => Response.json({ error: { code, message } }, { status, headers });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (request.method !== 'POST') return refuse(new RequestError(405, 'method_not_allowed', 'Use POST.'));
    if (!services) return refuse(new RequestError(503, 'not_configured', 'Integrations aren’t set up on this server yet.'));
    try {
      // The gateway also lets the public key through, so the member is checked here.
      const token = request.headers.get('Authorization')?.match(/^Bearer ([\w.-]+)$/)?.[1];
      const signedIn = token ? await services.client.auth.getUser(token) : null;
      const user = signedIn?.data.user;
      if (!user) return refuse(new RequestError(401, 'session_not_found', 'Your session has ended. Sign in again to continue.'));
      const body = await request.text();
      const parsed = requestSchema.safeParse(body.length <= MAX_REQUEST_LENGTH ? JSON.parse(body) : null);
      if (!parsed.success) return refuse(new RequestError(400, 'invalid_request', 'Studio Pulse couldn’t read that request.'));
      return Response.json(await perform(services, user.id, parsed.data), { headers });
    } catch (error) {
      if (error instanceof SyntaxError) return refuse(new RequestError(400, 'invalid_request', 'Studio Pulse couldn’t read that request.'));
      const problem = explain(error);
      // The code only: never a message, an address, a code or a token.
      console.log(JSON.stringify({ event: 'integration_request', error: problem.code, reason: error instanceof ProviderError ? error.code : undefined }));
      return refuse(problem);
    }
  };
}
