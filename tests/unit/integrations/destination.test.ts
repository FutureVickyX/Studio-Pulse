import { afterEach, describe, expect, it, vi } from 'vitest';

import { normalizeWebhookUrl } from '@studio-pulse/database';
import { isPublicAddress } from '../../../server/integrations/destination';
import { parseRetryAfter, postToPublicHost } from '../../../server/integrations/network';
import type { Connection, Network } from '../../../server/integrations/network';

describe('a webhook address', () => {
  it.each([
    ['https://example.com', 'https://example.com/'],
    ['  https://Hooks.Example.COM/a b?x=1#frag ', 'https://hooks.example.com/a%20b?x=1'],
    ['https://example.com:443/x', 'https://example.com/x'],
    ['https://bücher.example/x', 'https://xn--bcher-kva.example/x'],
  ])('%s is stored as %s', (input, stored) => {
    expect(normalizeWebhookUrl(input)).toBe(stored);
  });

  it.each([
    '', 'example.com', 'http://example.com', 'file:///etc/passwd', 'gopher://example.com', 'javascript:alert(1)',
    'https://example.com:8443/', 'https://user@example.com/', 'https://user:pass@example.com/',
    // Addresses, in every spelling the URL parser accepts.
    'https://127.0.0.1/', 'https://127.1/', 'https://0x7f000001/', 'https://2130706433/', 'https://017700000001/', 'https://[::1]/', 'https://[::ffff:127.0.0.1]/', 'https://8.8.8.8/', 'https://①②⑦.⓪.⓪.①/',
    // Names that only mean something inside a network.
    'https://localhost/', 'https://localhost./', 'https://app.localhost/', 'https://printer.local/', 'https://db.internal/', 'https://metadata.google.internal/', 'https://intranet/', 'https://kubernetes/', 'https://x.lan/', 'https://1.0.0.127.in-addr.arpa/', 'https://example.com./', 'https://a..b.com/', 'https://-a.com/',
    `https://${'a'.repeat(64)}.com/`, `https://example.com/${'a'.repeat(2048)}`,
  ])('refuses %s', (input) => {
    expect(normalizeWebhookUrl(input)).toBeNull();
  });
});

describe('a public address', () => {
  it.each(['1.1.1.1', '8.8.8.8', '93.184.215.14', '100.63.255.255', '100.128.0.0', '172.15.255.255', '172.32.0.0', '192.167.255.255', '223.255.255.255', '2606:4700:4700::1111', '2a00:1450:4001:81b::200e', '2001:4860:4860::8888'])('%s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    '0.0.0.0', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.255', '127.0.0.1', '127.255.255.254', '169.254.169.254', '172.16.0.1', '172.31.255.255',
    '192.0.0.1', '192.0.2.1', '192.88.99.1', '192.168.1.1', '198.18.0.1', '198.19.255.255', '198.51.100.1', '203.0.113.1', '224.0.0.1', '239.255.255.255', '240.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:8.8.8.8', '::ffff:7f00:1', '::127.0.0.1', '64:ff9b::7f00:1', '64:ff9b::8.8.8.8', '100::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fec0::1', 'ff02::1',
    '2001::1', '2001:db8::1', '2002:7f00:1::', '3fff::1', '4000::1',
    '', 'example.com', '1.2.3', '1.2.3.4.5', '01.2.3.4', '256.1.1.1', '1.2.3.4 ', '0x7f.0.0.1', ':::', '1::2::3', '2606:4700::g', 'fe80::1%eth0', '2606:4700:4700:0:0:0:0:0:1111',
  ])('not %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });
});

/** A server that answers with `chunks`, then ends the connection (or stays silent for ever). */
function network(options: { addresses?: string[]; chunks?: string[]; silent?: boolean; writes?: number } = {}) {
  const sent: string[] = [];
  const connect = vi.fn(async (_address: string, _host: string): Promise<Connection> => {
    const chunks = [...(options.chunks ?? ['HTTP/1.1 200 OK\r\n\r\n'])];
    return {
      async write(data) {
        const part = data.subarray(0, options.writes ?? data.length);
        sent.push(new TextDecoder().decode(part));
        return part.length;
      },
      async read(buffer) {
        const chunk = chunks.shift();
        if (chunk === undefined) return options.silent ? new Promise(() => undefined) : null;
        const bytes = new TextEncoder().encode(chunk);
        buffer.set(bytes);
        return bytes.length;
      },
      close,
    };
  });
  const close = vi.fn();
  const fake = {
    resolve: vi.fn(async (_host: string, type: 'A' | 'AAAA') => (options.addresses ?? ['93.184.215.14']).filter((address) => address.includes(':') === (type === 'AAAA'))),
    connect,
  } satisfies Network;
  return { fake, sent, close };
}
const post = (fake: Network, url = 'https://hooks.example.com/a?b=1', headers: Record<string, string> = { 'webhook-id': 'x' }, timeout = 1000) => postToPublicHost(fake, url, headers, '{"ü":1}', timeout);

describe('sending', () => {
  afterEach(() => vi.useRealTimers());

  it('connects to the address it checked, and asks for the name', async () => {
    const { fake, sent, close } = network({ writes: 7 });
    expect(await post(fake)).toEqual({ status: 200, retryAfter: null });
    expect(fake.connect).toHaveBeenCalledExactlyOnceWith('93.184.215.14', 'hooks.example.com');
    // Resolved once for each family, never again for the connection: nothing to rebind.
    expect(fake.resolve).toHaveBeenCalledTimes(2);
    expect(sent.join('')).toContain('POST /a?b=1 HTTP/1.1\r\nHost: hooks.example.com\r\nwebhook-id: x\r\nContent-Length: 8\r\nConnection: close\r\n\r\n');
    expect(close).toHaveBeenCalled();
  });

  it.each([[['127.0.0.1']], [['93.184.215.14', '10.0.0.1']], [['93.184.215.14', 'fd00::1']], [['nonsense']]])('never connects when the name gives %j', async (addresses) => {
    const { fake } = network({ addresses });
    await expect(post(fake)).rejects.toMatchObject({ code: 'blocked_destination' });
    expect(fake.connect).not.toHaveBeenCalled();
  });

  it('says when the name has no address', async () => {
    await expect(post(network({ addresses: [] }).fake)).rejects.toMatchObject({ code: 'dns_failed' });
  });

  it('gives up on a server that doesn’t answer, and closes the connection', async () => {
    vi.useFakeTimers();
    const { fake, close } = network({ chunks: ['HTTP/1.1 200'], silent: true });
    const result = expect(post(fake)).rejects.toMatchObject({ code: 'timeout' });
    await vi.advanceTimersByTimeAsync(1000);
    await result;
    expect(close).toHaveBeenCalled();
  });

  it('reads the status in any number of pieces and nothing after the headers', async () => {
    expect(await post(network({ chunks: ['HTTP/1.1 1', '00 Continue\r\n\r\nHTTP/1.1 503 No\r\nretry-', 'after: 30\r\n\r', '\nbody'] }).fake)).toEqual({ status: 503, retryAfter: 30 });
    // A redirect is an answer like any other: its address is never looked at.
    const { fake } = network({ chunks: ['HTTP/1.1 307 Moved\r\nLocation: https://127.0.0.1/\r\n\r\n'] });
    expect((await post(fake)).status).toBe(307);
    expect(fake.connect).toHaveBeenCalledTimes(1);
  });

  it.each([[['']], [['SSH-2.0-OpenSSH\r\n\r\n']], [['HTTP/1.1 200 OK\r\n']], [Array<string>(20).fill('x'.repeat(1000))]])('refuses an answer that isn’t HTTP', async (chunks) => {
    await expect(post(network({ chunks }).fake)).rejects.toMatchObject({ code: expect.stringMatching(/invalid_response|network/) });
  });

  it('stops listening to a server that sends interim answers without end', async () => {
    const { fake } = network({ chunks: Array<string>(5000).fill('HTTP/1.1 100 Continue\r\n\r\n') });
    await expect(post(fake)).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('can’t be made to send a header of someone else’s', async () => {
    const { fake, sent } = network();
    await expect(post(fake, undefined, { 'webhook-id': 'x\r\nX-Admin: 1' })).rejects.toMatchObject({ code: 'network' });
    await post(fake, 'https://hooks.example.com/a%0d%0aX-Admin:%201');
    expect(sent.join('')).not.toContain('\r\nX-Admin');
  });
});

it('reads Retry-After as seconds or as a date', () => {
  const now = Date.parse('2026-12-26T10:00:00Z');
  expect(parseRetryAfter('120', now)).toBe(120);
  expect(parseRetryAfter('Sat, 26 Dec 2026 10:05:00 GMT', now)).toBe(300);
  expect(parseRetryAfter('Sat, 26 Dec 2026 09:00:00 GMT', now)).toBe(0);
  for (const value of ['999999999', 'Fri, 31 Dec 9999 23:59:59 GMT']) expect(parseRetryAfter(value, now)).toBe(86_400);
  for (const value of [null, undefined, '', 'soon', '-5', '1e9']) expect(parseRetryAfter(value, now)).toBeNull();
});
