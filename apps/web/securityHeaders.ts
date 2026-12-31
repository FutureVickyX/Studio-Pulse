import { APP_ORIGIN } from '../../packages/shared-types/src/embed';

/**
 * The `_headers` file of the built site: Cloudflare adds these to every page and file. The session
 * is kept in the browser, so the policy is what stops injected code from running or sending it away.
 *
 * Styles allow inline ones because the animation library adds its own. The desktop app shows the
 * site in a frame in its window; no website can. The one form that leaves the site hands a new sign-in
 * to the desktop app, which waits for it on the same computer (src/lib/appSignIn.ts).
 */
export function securityHeaders(supabaseUrl: string | undefined): string {
  const policy = [
    `default-src 'self'`,
    `script-src 'self'`,
    `style-src 'self' 'unsafe-inline'`,
    `img-src 'self' data:`,
    `font-src 'self'`,
    `connect-src ${["'self'", ...server(supabaseUrl)].join(' ')}`,
    `object-src 'none'`,
    `base-uri 'none'`,
    `form-action 'self' http://127.0.0.1:*`,
    `frame-ancestors ${APP_ORIGIN}`,
  ];
  return `/*
  Content-Security-Policy: ${policy.join('; ')}
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
`;
}

/** Requests and live updates go to the same host. */
function server(url: string | undefined): string[] {
  const origin = url && URL.canParse(url) ? new URL(url).origin : '';
  return /^https?:\/\/[a-z0-9.:-]+$/i.test(origin) ? [origin, origin.replace(/^http/, 'ws')] : [];
}
