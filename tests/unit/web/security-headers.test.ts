import { describe, expect, it } from 'vitest';

import { securityHeaders } from '../../../apps/web/securityHeaders';

/** The policy as a map: `script-src` → its sources. */
function policy(url: string | undefined): Record<string, string> {
  const line = securityHeaders(url).split('\n').find((text) => text.includes('Content-Security-Policy:')) ?? '';
  return Object.fromEntries(line.slice(line.indexOf(':') + 1).split(';').map((part) => part.trim()).map((part) => [part.split(' ')[0], part.split(' ').slice(1).join(' ')]));
}

describe('the headers the site is served with', () => {
  it('run only its own scripts, and let only the desktop app show it in a frame', () => {
    expect(policy('https://abc.supabase.co')).toMatchObject({
      'default-src': `'self'`, 'script-src': `'self'`, 'object-src': `'none'`, 'base-uri': `'none'`, 'form-action': `'self' http://127.0.0.1:*`, 'frame-ancestors': 'http://tauri.localhost',
    });
  });

  it('connect to its own server only, for requests and for live updates', () => {
    expect(policy('https://abc.supabase.co/')['connect-src']).toBe(`'self' https://abc.supabase.co wss://abc.supabase.co`);
    expect(policy('http://127.0.0.1:54321')['connect-src']).toBe(`'self' http://127.0.0.1:54321 ws://127.0.0.1:54321`);
  });

  it('connect nowhere when the address is missing or isn’t one', () => {
    for (const url of [undefined, '', 'abc', 'https://a.co; script-src *']) expect(policy(url)['connect-src']).toBe(`'self'`);
  });

  it('are in the format Cloudflare reads: the pages, then one indented header per line, none too long', () => {
    const [pages, ...headers] = securityHeaders('https://abc.supabase.co').trimEnd().split('\n');
    expect(pages).toBe('/*');
    expect(headers.map((line) => line.split(':')[0])).toEqual(['  Content-Security-Policy', '  X-Content-Type-Options', '  Referrer-Policy']);
    for (const line of headers) expect(line.length).toBeLessThan(2000);
  });
});
