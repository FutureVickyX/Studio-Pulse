import { parseRetryAfter } from './network';
import { ProviderError } from './services';

const TIMEOUT_MS = 15_000;

export interface ProviderResponse {
  status: number;
  retryAfter: number | null;
  /** The parsed JSON object, or an empty one. Its fields are untrusted until checked. */
  body: Record<string, unknown>;
}

/**
 * One request to a provider's fixed address. Redirects are refused, because a followed one would
 * carry the token somewhere else. Throws a retryable `ProviderError` when no answer arrived.
 */
export async function request(
  fetcher: typeof fetch,
  url: string,
  init: { method?: string; headers?: Record<string, string>; form?: Record<string, string>; json?: unknown },
  now: number,
): Promise<ProviderResponse> {
  const headers: Record<string, string> = { Accept: 'application/json', ...init.headers };
  let body: string | undefined;
  if (init.form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(init.form).toString();
  } else if (init.json !== undefined) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
    body = JSON.stringify(init.json);
  }
  let response: Response;
  let text: string;
  try {
    response = await fetcher(url, {
      method: init.method ?? 'GET',
      headers,
      ...(body === undefined ? {} : { body }),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    text = await response.text();
  } catch {
    throw new ProviderError('retry', 'network');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  return {
    status: response.status,
    retryAfter: parseRetryAfter(response.headers.get('Retry-After'), now),
    body: isObject(parsed) ? parsed : {},
  };
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Basic authentication for a token endpoint, with the parts encoded as RFC 6749 asks. */
export function basicAuth(app: { id: string; secret: string }): string {
  return `Basic ${btoa(`${encodeURIComponent(app.id)}:${encodeURIComponent(app.secret)}`)}`;
}

/** What a token endpoint gave us. */
export interface Grant {
  accessToken: string;
  refreshToken: string | null;
  scopes: string;
  /** Null when the token does not expire. */
  expiresAt: string | null;
}

export function readGrant(body: Record<string, unknown>, now: number): Grant {
  const accessToken = text(body.access_token);
  if (!accessToken) throw new ProviderError('rejected', 'invalid_response');
  const expiresIn = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : null;
  return {
    accessToken,
    refreshToken: text(body.refresh_token),
    scopes: text(body.scope) ?? '',
    expiresAt: expiresIn === null ? null : new Date(now + expiresIn * 1000).toISOString(),
  };
}
