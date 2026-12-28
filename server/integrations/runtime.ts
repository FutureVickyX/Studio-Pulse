/** The parts that only exist in the Edge runtime: its settings, DNS and sockets. */

import { createClient } from '@supabase/supabase-js';
import type { Database } from '@studio-pulse/database';

import { createSealer } from './crypto';
import type { Connection, Network } from './network';
import type { AppCredentials, IntegrationConfig, OAuthProvider, Services } from './services';

declare const Deno: {
  env: { get(key: string): string | undefined };
  resolveDns(host: string, type: 'A' | 'AAAA'): Promise<string[]>;
  connect(options: { hostname: string; port: number }): Promise<Connection>;
  startTls(connection: Connection, options: { hostname: string }): Promise<Connection>;
};

const network: Network = {
  resolve: (host, type) => Deno.resolveDns(host, type),
  async connect(address, host) {
    const connection = await Deno.connect({ hostname: address, port: 443 });
    try {
      return await Deno.startTls(connection, { hostname: host });
    } catch (error) {
      connection.close();
      throw error;
    }
  },
};

/** The web app's address, or null when it is missing or can't be a redirect address. */
export function readWebUrl(value: string | undefined): string | null {
  try {
    const url = new URL(value?.trim() ?? '');
    const local = url.protocol === 'http:' && url.hostname === 'localhost';
    if ((url.protocol !== 'https:' && !local) || url.username || url.password || url.search || url.hash) return null;
    return url.href.endsWith('/') ? url.href : `${url.href}/`;
  } catch {
    return null;
  }
}

export function readConfig(env: (name: string) => string | undefined): IntegrationConfig | null {
  const webUrl = readWebUrl(env('STUDIO_PULSE_WEB_URL'));
  if (!webUrl) return null;
  const apps: Partial<Record<OAuthProvider, AppCredentials>> = {};
  const prefixes = { slack: 'SLACK', google_calendar: 'GOOGLE', figma: 'FIGMA' } as const;
  for (const [provider, prefix] of Object.entries(prefixes)) {
    const id = env(`${prefix}_CLIENT_ID`)?.trim();
    const secret = env(`${prefix}_CLIENT_SECRET`)?.trim();
    if (id && secret) apps[provider as OAuthProvider] = { id, secret };
  }
  return { webUrl, apps };
}

let ready: Services | undefined;

/** Null until every required setting is there. Says in the log which kind is missing, not its value. */
export async function connectServices(): Promise<Services | null> {
  if (ready) return ready;
  const env = (name: string) => Deno.env.get(name);
  const url = env('SUPABASE_URL');
  const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
  const encryptionKey = env('INTEGRATIONS_ENCRYPTION_KEY');
  const config = readConfig(env);
  if (!url || !serviceKey || !encryptionKey || !config) {
    console.log(JSON.stringify({ event: 'integration_setup', webUrl: config !== null, encryptionKey: Boolean(encryptionKey) }));
    return null;
  }
  ready = {
    client: createClient<Database>(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } }),
    config,
    sealer: await createSealer(encryptionKey, env('INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS') || undefined),
    fetch: (input, init) => fetch(input, init),
    network,
    now: () => Date.now(),
  };
  return ready;
}
