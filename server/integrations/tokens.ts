/**
 * Provider tokens: encrypted before they are stored, refreshed by one run at a time, and never
 * returned to a client or written to a log.
 */

import { refreshFigmaToken } from './figma';
import { refreshGoogleToken, revokeGoogleToken } from './google';
import type { Grant } from './request';
import { ProviderError, rpc } from './services';
import type { OAuthProvider, Services } from './services';
import { refreshSlackToken, revokeSlackToken } from './slack';

/** Refresh this long before a token expires, so it can't run out during a request. */
const REFRESH_MARGIN_MS = 2 * 60_000;

/** The connection can't be used until its owner connects again; it is already marked as such. */
export class ConnectionError extends Error {
  constructor() {
    super('needs_reconnect');
  }
}

interface StoredToken {
  connectionId: string;
  provider: OAuthProvider;
  workspaceId: string;
  userId: string | null;
  secret: string;
  expiresAt: string | null;
  claim: string | null;
}

interface TokenPair {
  accessToken: string;
  refreshToken: string | null;
}

/** What a token's ciphertext is bound to. Moved to another member, workspace or provider, it won't open. */
export function tokenContext(owner: { provider: string; workspaceId: string; userId: string | null }): string {
  return `token:${owner.provider}:${owner.workspaceId}:${owner.userId ?? '-'}`;
}

export function sealGrant(services: Services, owner: Parameters<typeof tokenContext>[0], grant: Grant): Promise<string> {
  const pair: TokenPair = { accessToken: grant.accessToken, refreshToken: grant.refreshToken };
  return services.sealer.seal(JSON.stringify(pair), tokenContext(owner));
}

async function openPair(services: Services, stored: Pick<StoredToken, 'provider' | 'workspaceId' | 'userId' | 'secret'>) {
  const { text, stale } = await services.sealer.open(stored.secret, tokenContext(stored));
  return { pair: JSON.parse(text) as TokenPair, text, stale };
}

type FailureCode = 'revoked' | 'refresh_failed' | 'missing_scope' | 'account_inactive' | 'unreadable';

async function failConnection(services: Services, stored: StoredToken, code: FailureCode): Promise<never> {
  await rpc(services.client, 'fail_integration_connection', {
    p_connection: stored.connectionId,
    p_secret: stored.secret,
    p_code: code,
  });
  throw new ConnectionError();
}

const refreshers = {
  slack: refreshSlackToken,
  google_calendar: refreshGoogleToken,
  figma: refreshFigmaToken,
} as const;

async function read(services: Services, connectionId: string, refresh: boolean): Promise<StoredToken> {
  const stored = (await rpc(services.client, 'read_integration_token', {
    p_connection: connectionId,
    p_refresh: refresh,
  })) as unknown as StoredToken | null;
  if (!stored) throw new ConnectionError();
  return stored;
}

interface OpenToken {
  stored: StoredToken;
  accessToken: string;
  /** Issued a moment ago, so asking for another one won't help. */
  fresh: boolean;
}

/** Gets a new access token, or the one another run got since `stale` was read. */
async function renew(services: Services, connectionId: string, stale: string): Promise<OpenToken> {
  const stored = await read(services, connectionId, true);
  const { pair } = await openPair(services, stored);
  if (pair.accessToken !== stale) return { stored, accessToken: pair.accessToken, fresh: true };
  if (!pair.refreshToken) return failConnection(services, stored, 'revoked');
  // Another run is refreshing it right now. Slack accepts each refresh token only once.
  if (!stored.claim) throw new ProviderError('retry', 'token_busy');
  const app = services.config.apps[stored.provider];
  if (!app) throw new ProviderError('rejected', 'not_configured');
  let grant: Grant;
  try {
    grant = await refreshers[stored.provider](services.fetch, app, pair.refreshToken, services.now());
  } catch (error) {
    if (error instanceof ProviderError && error.reason === 'auth') {
      return failConnection(services, stored, error.code === 'account_inactive' ? 'account_inactive' : 'refresh_failed');
    }
    throw error;
  }
  const next = { ...grant, refreshToken: grant.refreshToken ?? pair.refreshToken };
  const secret = await sealGrant(services, stored, next);
  const store = () =>
    rpc(services.client, 'store_integration_token', {
      p_connection: connectionId,
      p_claim: stored.claim ?? '',
      p_secret: secret,
      p_expires_at: next.expiresAt,
    });
  // The old refresh token may already be used up, so one failed write must not lose the new one.
  const saved = await store().catch(store).catch(store);
  // Disconnected or connected again meanwhile: what is stored now is the truth.
  if (!saved) return open(services, connectionId);
  return { stored: { ...stored, secret, expiresAt: next.expiresAt }, accessToken: next.accessToken, fresh: true };
}

async function open(services: Services, connectionId: string): Promise<OpenToken> {
  const stored = await read(services, connectionId, false);
  let opened;
  try {
    opened = await openPair(services, stored);
  } catch {
    // Made with a key this server no longer has.
    return failConnection(services, stored, 'unreadable');
  }
  if (opened.stale) {
    const secret = await services.sealer.seal(opened.text, tokenContext(stored));
    const resealed = await rpc(services.client, 'reseal_integration_secret', {
      p_kind: 'token',
      p_id: connectionId,
      p_old: stored.secret,
      p_new: secret,
    });
    if (resealed) stored.secret = secret;
  }
  return { stored, accessToken: opened.pair.accessToken, fresh: false };
}

export type TokenCall = <T>(run: (accessToken: string) => Promise<T>) => Promise<T>;

/**
 * Runs requests with a connection's token. A token about to expire is refreshed first, and one the
 * provider turns down is refreshed once. When that isn't possible the connection is marked as
 * needing its owner, and the call throws `ConnectionError`.
 */
export function useConnection(services: Services, connectionId: string): TokenCall {
  let current: OpenToken | undefined;
  let loading: Promise<OpenToken> | undefined;
  /** A token other than `used`. Requests that ask at the same time wait for one answer. */
  const token = async (used?: OpenToken): Promise<OpenToken> => {
    if (current && current !== used) return current;
    loading ??= (used ? renew(services, connectionId, used.accessToken) : open(services, connectionId))
      .then((next) => (current = next))
      .finally(() => {
        loading = undefined;
      });
    return loading;
  };
  return async (run) => {
    let used = await token();
    const { expiresAt } = used.stored;
    if (expiresAt !== null && Date.parse(expiresAt) - services.now() < REFRESH_MARGIN_MS) used = await token(used);
    try {
      return await run(used.accessToken);
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      if (error.reason === 'scope') return failConnection(services, used.stored, 'missing_scope');
      if (error.reason !== 'auth') throw error;
      if (error.code === 'account_inactive') return failConnection(services, used.stored, 'account_inactive');
      if (!used.fresh) {
        used = await token(used);
        try {
          return await run(used.accessToken);
        } catch (again) {
          if (!(again instanceof ProviderError && again.reason === 'auth')) throw again;
        }
      }
      // The provider just issued this token and still says no, so the connection itself is fine.
      throw new ProviderError('rejected', 'unauthorized');
    }
  };
}

const REVOKE_LIMIT = 10;

/** Withdraws the tokens of removed connections at the provider. */
export async function revokeRemovedTokens(services: Services): Promise<number> {
  const rows = (await rpc(services.client, 'claim_integration_revocations', { p_limit: REVOKE_LIMIT })) as unknown as {
    id: string;
    provider: 'slack' | 'google_calendar';
    workspaceId: string;
    userId: string | null;
    secret: string;
  }[];
  let revoked = 0;
  await Promise.all(
    rows.map(async (row) => {
      try {
        const { pair } = await openPair(services, row);
        if (row.provider === 'slack') await revokeSlackToken(services.fetch, pair.accessToken, services.now());
        else await revokeGoogleToken(services.fetch, pair.refreshToken ?? pair.accessToken, services.now());
        await rpc(services.client, 'finish_integration_revocation', { p_id: row.id });
        revoked += 1;
      } catch {
        // Tried again later, up to six times; the database sets the wait.
      }
    }),
  );
  return revoked;
}
