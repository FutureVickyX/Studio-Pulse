/**
 * Slack, Google and Figma send the browser back to the app's address with `?code&state`. Supabase
 * sign-in links use the same names, so ours are taken out of the address before the Supabase
 * client exists and could mistake the code for its own. They are kept in memory only, until
 * Settings › Integrations finishes the connection, after signing in again if need be.
 */

/** What the `integrations` function puts in `state`. */
const STATE = /^sp_[A-Za-z0-9_-]{43}$/;

export interface ProviderReturn {
  readonly state: string;
  /** Null when the person declined there. */
  readonly code: string | null;
}

export function readProviderReturn(search: string): ProviderReturn | null {
  const params = new URLSearchParams(search);
  const state = params.get('state') ?? '';
  return STATE.test(state) ? { state, code: params.get('code') || null } : null;
}

let waiting: ProviderReturn | null = null;

/** Called once, before anything is rendered. */
export function captureProviderReturn(): void {
  waiting = readProviderReturn(window.location.search);
  if (waiting) window.history.replaceState(null, '', `${window.location.pathname}#/settings/integrations`);
}

/** Puts back an answer that may not have reached the server, for the next visit. */
export function keepProviderReturn(from: ProviderReturn): void {
  waiting ??= from;
}

/** The answer that still has to be handled. Only one caller gets it. */
export function takeProviderReturn(): ProviderReturn | null {
  const taken = waiting;
  waiting = null;
  return taken;
}
