/**
 * Sends one HTTPS request to an address that was checked first.
 *
 * `fetch` resolves the name again when it connects, so a name that answers with a public address
 * to the check and an internal one to the connection would get through. Here the name is resolved
 * once, every answer is checked, and the connection goes to the checked address. The certificate is
 * still verified for the name. Redirects are not followed and the response body is not read.
 */

import { isPublicAddress } from './destination';

export interface Connection {
  read(buffer: Uint8Array): Promise<number | null>;
  write(data: Uint8Array): Promise<number>;
  close(): void;
}

/** What the runtime provides; replaced by a fake in tests. */
export interface Network {
  resolve(host: string, type: 'A' | 'AAAA'): Promise<string[]>;
  /** A TLS connection to `address` on port 443, with the certificate checked for `host`. */
  connect(address: string, host: string): Promise<Connection>;
}

export type SendFailure = 'blocked_destination' | 'dns_failed' | 'timeout' | 'network' | 'invalid_response';

export class SendError extends Error {
  constructor(readonly code: SendFailure) {
    super(code);
  }
}

export interface SendResult {
  status: number;
  /** Seconds the receiver asked to wait. */
  retryAfter: number | null;
}

const MAX_HEAD_BYTES = 16 * 1024;
/** No receiver's wish is followed further than this, and a date in the year 9999 stays a small number. */
const MAX_RETRY_AFTER = 86_400;

async function checkedAddress(network: Network, host: string): Promise<string> {
  const answers = await Promise.all(
    (['A', 'AAAA'] as const).map((type) => network.resolve(host, type).catch((): string[] => [])),
  );
  const addresses = answers.flat();
  const [first] = addresses;
  if (first === undefined) throw new SendError('dns_failed');
  // One internal answer among public ones is not a mistake worth guessing about.
  if (!addresses.every(isPublicAddress)) throw new SendError('blocked_destination');
  return first;
}

/** `Retry-After` as seconds: a number, or a date. */
export function parseRetryAfter(value: string | null | undefined, now: number): number | null {
  const text = value?.trim() ?? '';
  if (/^\d{1,9}$/.test(text)) return Math.min(Number(text), MAX_RETRY_AFTER);
  const date = /^[A-Za-z]{3}, /.test(text) ? Date.parse(text) : Number.NaN;
  return Number.isNaN(date) ? null : Math.min(Math.max(0, Math.ceil((date - now) / 1000)), MAX_RETRY_AFTER);
}

function parseHead(head: string, now: number): SendResult {
  const [statusLine = '', ...lines] = head.split('\r\n');
  const status = /^HTTP\/1\.[01] (\d{3})( |$)/.exec(statusLine)?.[1];
  if (!status) throw new SendError('invalid_response');
  const retry = lines.find((line) => /^retry-after:/i.test(line))?.replace(/^[^:]*:/, '');
  return { status: Number(status), retryAfter: parseRetryAfter(retry, now) };
}

async function readHead(connection: Connection, now: number): Promise<SendResult> {
  const decoder = new TextDecoder('latin1');
  const buffer = new Uint8Array(4096);
  let text = '';
  // Everything that arrived, interim answers included: they could otherwise go on for ever.
  let received = 0;
  for (;;) {
    let end = text.indexOf('\r\n\r\n');
    while (end >= 0) {
      const result = parseHead(text.slice(0, end), now);
      // An interim answer (100, 103) comes before the real one.
      if (result.status >= 200) return result;
      text = text.slice(end + 4);
      end = text.indexOf('\r\n\r\n');
    }
    if (received > MAX_HEAD_BYTES) throw new SendError('invalid_response');
    const count = await connection.read(buffer);
    if (count === null) throw new SendError(text === '' ? 'network' : 'invalid_response');
    received += count;
    text += decoder.decode(buffer.subarray(0, count));
  }
}

/** POSTs `body` to a URL `normalizeWebhookUrl` accepted. Throws `SendError` when no answer arrived. */
export async function postToPublicHost(
  network: Network,
  target: string,
  headers: Readonly<Record<string, string>>,
  body: string,
  timeoutMs: number,
): Promise<SendResult> {
  const url = new URL(target);
  const payload = new TextEncoder().encode(body);
  const lines = [
    `POST ${url.pathname}${url.search} HTTP/1.1`,
    `Host: ${url.hostname}`,
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    `Content-Length: ${payload.length}`,
    'Connection: close',
  ];
  // The URL parser escapes line breaks and every header value is made here; this is the backstop.
  if (lines.some((line) => /[\r\n\0]/.test(line))) throw new SendError('network');
  const head = new TextEncoder().encode(`${lines.join('\r\n')}\r\n\r\n`);

  let connection: Connection | undefined;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    try {
      connection?.close();
    } catch {
      // Already closed by the other side.
    }
  };
  const send = async (): Promise<SendResult> => {
    const address = await checkedAddress(network, url.hostname);
    connection = await network.connect(address, url.hostname);
    if (expired) {
      close();
      throw new SendError('timeout');
    }
    for (const part of [head, payload]) {
      for (let sent = 0; sent < part.length; ) sent += await connection.write(part.subarray(sent));
    }
    return readHead(connection, Date.now());
  };
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      close();
      reject(new SendError('timeout'));
    }, timeoutMs);
  });
  const request = send();
  // Settled by the race; without this, losing it would be an unhandled rejection.
  request.catch(() => undefined);
  try {
    return await Promise.race([request, timeout]);
  } catch (error) {
    throw error instanceof SendError ? error : new SendError('network');
  } finally {
    clearTimeout(timer);
    close();
  }
}
