/**
 * Encryption for provider tokens and webhook secrets, and webhook signatures.
 *
 * The key exists only as an Edge secret, so the database, its backups and the service-role key
 * alone hold nothing usable. Every ciphertext is bound to a context (its owner and purpose):
 * copied to another row, it does not open.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

type Bytes = Uint8Array<ArrayBuffer>;

function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

export function toBase64Url(bytes: Uint8Array): string {
  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Standard or URL-safe base64, with or without padding. Throws on anything else. */
export function fromBase64(text: string): Bytes {
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(text)) throw new Error('invalid base64');
  const plain = atob(text.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, ''));
  return Uint8Array.from(plain, (char) => char.charCodeAt(0));
}

export function randomBytes(length: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(length));
}

async function sha256(text: string): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

export async function sha256Hex(text: string): Promise<string> {
  return Array.from(await sha256(text), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A PKCE verifier and its S256 challenge (RFC 7636). */
export async function createPkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = toBase64Url(randomBytes(32));
  return { verifier, challenge: toBase64Url(await sha256(verifier)) };
}

export interface Sealer {
  seal(text: string, context: string): Promise<string>;
  /** `stale`: sealed with the previous key, so it should be sealed again. Throws when it can't be opened. */
  open(sealed: string, context: string): Promise<{ text: string; stale: boolean }>;
}

interface SealingKey {
  id: string;
  key: CryptoKey;
}

async function importKey(encoded: string): Promise<SealingKey> {
  let bytes: Bytes;
  try {
    bytes = fromBase64(encoded.trim());
  } catch {
    throw new Error('the encryption key is not base64');
  }
  if (bytes.length !== 32) throw new Error('the encryption key must be 32 bytes');
  const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
  // Names the key without revealing it, so a changed key is recognised rather than guessed at.
  const id = toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).slice(0, 6));
  return { id, key };
}

export async function createSealer(current: string, previous?: string): Promise<Sealer> {
  const active = await importKey(current);
  const keys = [active, ...(previous ? [await importKey(previous)] : [])];
  return {
    async seal(text, context) {
      const iv = randomBytes(12);
      const sealed = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: encoder.encode(context) },
        active.key,
        encoder.encode(text),
      );
      return ['1', active.id, toBase64Url(iv), toBase64Url(new Uint8Array(sealed))].join('.');
    },
    async open(sealed, context) {
      const [version, id, iv, body, ...rest] = sealed.split('.');
      const found = keys.find((candidate) => candidate.id === id);
      if (version !== '1' || !found || !iv || !body || rest.length > 0) throw new Error('unreadable secret');
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: fromBase64(iv), additionalData: encoder.encode(context) },
        found.key,
        fromBase64(body),
      );
      return { text: decoder.decode(plain), stale: found !== active };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Webhook signatures (Standard Webhooks 1.0, symmetric)
// ---------------------------------------------------------------------------------------------

const SECRET_PREFIX = 'whsec_';

export function createWebhookSecret(): string {
  return SECRET_PREFIX + toBase64(randomBytes(32));
}

/** `webhook-signature`: one `v1,<base64>` for each secret, so a receiver can change over. */
export async function signWebhook(
  secrets: readonly string[],
  message: { id: string; timestamp: number; body: string },
): Promise<string> {
  const content = encoder.encode(`${message.id}.${message.timestamp}.${message.body}`);
  const signatures = await Promise.all(
    secrets.map(async (secret) => {
      const bytes = fromBase64(secret.slice(SECRET_PREFIX.length));
      const key = await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      return `v1,${toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', key, content)))}`;
    }),
  );
  return signatures.join(' ');
}
