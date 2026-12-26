import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { createPkce, createSealer, createWebhookSecret, fromBase64, sha256Hex, signWebhook } from '../../../server/integrations/crypto';

const keyA = btoa('A'.repeat(32));
const keyB = btoa('B'.repeat(32));

describe('sealing a token', () => {
  it('opens only with its key and in its place', async () => {
    const sealer = await createSealer(keyA);
    const sealed = await sealer.seal('xoxb-token ü', 'token:slack:w1');
    expect(sealed).not.toContain('xoxb');
    expect(await sealer.open(sealed, 'token:slack:w1')).toEqual({ text: 'xoxb-token ü', stale: false });
    await expect(sealer.open(sealed, 'token:slack:w2')).rejects.toThrow();
    await expect((await createSealer(keyB)).open(sealed, 'token:slack:w1')).rejects.toThrow('unreadable secret');
  });

  it('notices any change', async () => {
    const sealer = await createSealer(keyA);
    const sealed = await sealer.seal('secret', 'c');
    const [version, id, iv, body = ''] = sealed.split('.');
    const flipped = (body.startsWith('A') ? 'B' : 'A') + body.slice(1);
    for (const broken of ['', 'x', [version, id, iv, flipped].join('.'), `${sealed}.x`, ['2', id, iv, body].join('.'), [version, id, iv].join('.')]) {
      await expect(sealer.open(broken, 'c'), broken).rejects.toThrow();
    }
  });

  it('never gives the same ciphertext twice', async () => {
    const sealer = await createSealer(keyA);
    expect(await sealer.seal('a', 'c')).not.toBe(await sealer.seal('a', 'c'));
  });

  it('opens what the previous key sealed, and says so', async () => {
    const sealed = await (await createSealer(keyA)).seal('a', 'c');
    expect(await (await createSealer(keyB, keyA)).open(sealed, 'c')).toEqual({ text: 'a', stale: true });
  });

  it('refuses a key that isn’t 32 bytes, without repeating it', async () => {
    for (const key of ['', 'short', btoa('x'.repeat(16)), 'not base64!!']) {
      const error = await createSealer(key).then(() => null, (reason: Error) => reason);
      expect(error?.message).toMatch(/^the encryption key/);
      if (key) expect(error?.message).not.toContain(key);
    }
  });
});

describe('webhook signatures', () => {
  it('match the published Standard Webhooks example', async () => {
    const signature = await signWebhook(['whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'], {
      id: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
      timestamp: 1614265330,
      body: '{"test": 2432232314}',
    });
    expect(signature).toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=');
  });

  it('are HMAC-SHA256 over the bytes that are sent, one per secret', async () => {
    const secrets = [createWebhookSecret(), createWebhookSecret()];
    const body = '{"title":"Größe 🎨"}';
    const expected = secrets.map((secret) => `v1,${createHmac('sha256', fromBase64(secret.slice(6))).update(`id.7.${body}`, 'utf8').digest('base64')}`);
    expect(await signWebhook(secrets, { id: 'id', timestamp: 7, body })).toBe(expected.join(' '));
  });

  it('use a new 32-byte secret each time', () => {
    const secret = createWebhookSecret();
    expect(fromBase64(secret.slice(6))).toHaveLength(32);
    expect(createWebhookSecret()).not.toBe(secret);
  });
});

it('makes the PKCE challenge from the verifier (RFC 7636)', async () => {
  const { verifier, challenge } = await createPkce();
  expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const hex = await sha256Hex(verifier);
  expect(Buffer.from(challenge, 'base64url').toString('hex')).toBe(hex);
});
