/** Figma REST API. https://developers.figma.com/docs/rest-api/ */

import { basicAuth, isObject, readGrant, request, text } from './request';
import type { Grant } from './request';
import { ProviderError } from './services';
import type { AppCredentials } from './services';

/** Names and dates of files the member can already open. Not their contents, comments or teams. */
export const FIGMA_SCOPE = 'file_metadata:read';

const API = 'https://api.figma.com/v1';
const FILE_PATH = /^\/(?:file|design|proto|board|slides|deck|make|site|buzz)\/([A-Za-z0-9]{10,128})(?:\/|$)/;
const BRANCH_PATH = /\/branch\/([A-Za-z0-9]{10,128})(?:\/|$)/;

/** The file key of a figma.com link, or null when it isn't a link to a file. */
export function figmaFileKey(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || (url.hostname !== 'figma.com' && url.hostname !== 'www.figma.com')) return null;
  const file = FILE_PATH.exec(url.pathname);
  // A branch is a file of its own, with its own key.
  return file ? (BRANCH_PATH.exec(url.pathname)?.[1] ?? file[1] ?? null) : null;
}

export function figmaAuthorizeUrl(app: AppCredentials, redirectUri: string, state: string, challenge: string): string {
  const query = new URLSearchParams({
    client_id: app.id,
    redirect_uri: redirectUri,
    scope: FIGMA_SCOPE,
    state,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `https://www.figma.com/oauth?${query}`;
}

async function token(fetcher: typeof fetch, app: AppCredentials, path: string, form: Record<string, string>, now: number): Promise<Grant> {
  const { status, retryAfter, body } = await request(
    fetcher,
    `${API}/oauth/${path}`,
    { method: 'POST', headers: { Authorization: basicAuth(app) }, form },
    now,
  );
  if (status === 200) return readGrant(body, now);
  if (status === 429 || status >= 500) throw new ProviderError('retry', 'provider_unavailable', retryAfter);
  throw new ProviderError('auth', 'token_refused');
}

export function exchangeFigmaCode(
  fetcher: typeof fetch,
  app: AppCredentials,
  input: { code: string; redirectUri: string; verifier: string },
  now: number,
): Promise<Grant> {
  return token(
    fetcher,
    app,
    'token',
    { grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri, code_verifier: input.verifier },
    now,
  );
}

/** Figma keeps the same refresh token, so its answer has none. */
export async function refreshFigmaToken(
  fetcher: typeof fetch,
  app: AppCredentials,
  refreshToken: string,
  now: number,
): Promise<Grant> {
  const grant = await token(fetcher, app, 'refresh', { refresh_token: refreshToken }, now);
  return { ...grant, refreshToken: grant.refreshToken ?? refreshToken };
}

export interface FigmaFile {
  name: string;
  editorType: string | null;
  lastEditedAt: string | null;
}

export async function readFigmaFile(fetcher: typeof fetch, accessToken: string, key: string, now: number): Promise<FigmaFile> {
  const { status, retryAfter, body } = await request(
    fetcher,
    `${API}/files/${key}/meta`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
    now,
  );
  if (status === 429 || status >= 500) {
    throw new ProviderError('retry', status === 429 ? 'rate_limited' : 'provider_unavailable', retryAfter);
  }
  if (status === 404 || status === 400) throw new ProviderError('not_found', 'not_found');
  if (status === 401 || status === 403) throw new ProviderError('auth', 'unauthorized');
  const file = isObject(body.file) ? body.file : {};
  const name = text(file.name);
  if (status !== 200 || !name) throw new ProviderError('rejected', 'invalid_response');
  const edited = Date.parse(text(file.last_touched_at) ?? '');
  return {
    name,
    editorType: text(file.editorType),
    lastEditedAt: Number.isNaN(edited) ? null : new Date(edited).toISOString(),
  };
}
