import type { Database, StudioPulseClient } from '@studio-pulse/database';

import type { Sealer } from './crypto';
import type { Network } from './network';

export interface AppCredentials {
  id: string;
  secret: string;
}

/** The providers that have an app of their own: `id` and `secret` come from Edge secrets. */
export type OAuthProvider = 'slack' | 'google_calendar' | 'figma';

export interface IntegrationConfig {
  /** Where the web app is served, ending in a slash. Also the redirect address given to providers. */
  webUrl: string;
  apps: Partial<Record<OAuthProvider, AppCredentials>>;
}

/** Everything the integration code needs from outside, so tests can replace each part. */
export interface Services {
  /** Service role: it bypasses row level security, so it only calls the functions made for it. */
  client: StudioPulseClient;
  config: IntegrationConfig;
  sealer: Sealer;
  fetch: typeof fetch;
  network: Network;
  now(): number;
}

type Functions = Database['public']['Functions'];

/** A database function refused or failed. `message` is only shown for the codes Studio Pulse raises. */
export class DatabaseError extends Error {
  constructor(
    readonly code: string | null,
    message: string,
  ) {
    super(message);
  }
}

export async function rpc<Name extends keyof Functions>(
  client: StudioPulseClient,
  name: Name,
  args: Functions[Name]['Args'],
): Promise<Functions[Name]['Returns']> {
  const { data, error } = await client.rpc(name as never, args as never);
  if (error) throw new DatabaseError(error.code ?? null, error.message);
  return data as Functions[Name]['Returns'];
}

export type ProviderFailure =
  /** The token is not accepted: refresh it, or ask the person to connect again. */
  | 'auth'
  /** The token lacks a permission. */
  | 'scope'
  /** Worth trying again later. */
  | 'retry'
  | 'not_found'
  | 'conflict'
  /** Trying the same request again gives the same answer. */
  | 'rejected';

/** A provider's answer, reduced to what the caller has to decide. `code` is ours, never their text. */
export class ProviderError extends Error {
  constructor(
    readonly reason: ProviderFailure,
    readonly code: string,
    readonly retryAfter: number | null = null,
  ) {
    super(`${reason}: ${code}`);
  }
}

/** Seconds to wait and a short code, for anything that went wrong while working through a queue. */
export function describeFailure(error: unknown): { code: string; retryAfter: number | null } {
  if (error instanceof ProviderError) return { code: error.code, retryAfter: error.retryAfter };
  return { code: error instanceof DatabaseError ? 'database' : 'unexpected', retryAfter: null };
}

/** Deliveries claimed in one run. An Edge function gets about two seconds of processor time, whatever the waiting. */
export const RUN_LIMIT = 200;

/**
 * Works through a queue, `places` pieces of work at a time, until nothing is due or `open` says
 * stop. It claims only what can start at once: work that was claimed and then left waiting for a
 * slow neighbour would use up a try. `work` handles its own errors.
 */
export async function drain<T>(
  places: number,
  open: () => boolean,
  claim: (free: number) => Promise<readonly T[]>,
  work: (item: T) => Promise<void>,
): Promise<void> {
  const running = new Set<Promise<void>>();
  try {
    while (open()) {
      const idle = running.size === 0;
      const items = await claim(places - running.size);
      for (const item of items) {
        const job = work(item).finally(() => running.delete(job));
        running.add(job);
      }
      // Work that is under way can hold back the rest, so an empty claim is the end only without any.
      if (idle && items.length === 0) return;
      if (running.size > 0 && (items.length === 0 || running.size >= places)) await Promise.race(running);
    }
  } finally {
    await Promise.all(running);
  }
}

/** Runs `work` over `items`, at most `size` at a time. Each piece of work handles its own errors. */
export async function inParallel<T>(items: readonly T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = items.values();
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      for (const item of queue) await work(item);
    }),
  );
}
