import { signWebhook } from './crypto';
import { SendError, postToPublicHost } from './network';
import { RUN_LIMIT, drain, rpc } from './services';
import type { Services } from './services';

const TIMEOUT_MS = 10_000;
const PARALLEL = 10;

interface WebhookDelivery {
  id: string;
  token: string;
  endpointId: string;
  url: string;
  secret: string;
  previousSecret: string | null;
  eventId: string;
  kind: string;
  workspaceId: string;
  createdAt: string;
  data: Record<string, unknown>;
}

export interface DeliveryResult {
  outcome: 'delivered' | 'retry' | 'failed';
  status: number | null;
  error: string | null;
  retryAfter: number | null;
}

/** What a signing secret's ciphertext is bound to. */
export function webhookContext(endpointId: string): string {
  return `webhook:${endpointId}`;
}

/** Opens a secret, and seals it again when it was made with the previous encryption key. */
async function openSecret(services: Services, endpointId: string, sealed: string): Promise<string> {
  const { text, stale } = await services.sealer.open(sealed, webhookContext(endpointId));
  if (stale) {
    await rpc(services.client, 'reseal_integration_secret', {
      p_kind: 'webhook',
      p_id: endpointId,
      p_old: sealed,
      p_new: await services.sealer.seal(text, webhookContext(endpointId)),
    });
  }
  return text;
}

/** The same bytes on every try, so a receiver can compare repeats. */
export function webhookBody(delivery: Pick<WebhookDelivery, 'kind' | 'createdAt' | 'workspaceId' | 'data'>): string {
  return JSON.stringify({
    type: delivery.kind,
    timestamp: new Date(delivery.createdAt).toISOString(),
    workspaceId: delivery.workspaceId,
    data: delivery.data,
  });
}

function outcome(status: number, retryAfter: number | null): DeliveryResult {
  if (status >= 200 && status < 300) return { outcome: 'delivered', status, error: null, retryAfter: null };
  // 410 Gone is how a receiver says it wants no more; the database pauses the webhook.
  if (status === 410) return { outcome: 'failed', status, error: 'gone', retryAfter: null };
  return { outcome: 'retry', status, error: status >= 300 && status < 400 ? 'redirect' : 'http_error', retryAfter };
}

async function send(services: Services, delivery: WebhookDelivery): Promise<DeliveryResult> {
  let secrets: string[];
  try {
    secrets = [await openSecret(services, delivery.endpointId, delivery.secret)];
  } catch {
    // Most likely this server's encryption key, which its operator can put right in the meantime.
    return { outcome: 'retry', status: null, error: 'unreadable_secret', retryAfter: null };
  }
  if (delivery.previousSecret) {
    // After the key was lost or changed, a new secret must work although the old one can't be read.
    await openSecret(services, delivery.endpointId, delivery.previousSecret).then((secret) => secrets.push(secret), () => undefined);
  }
  const body = webhookBody(delivery);
  const timestamp = Math.floor(services.now() / 1000);
  try {
    const answer = await postToPublicHost(
      services.network,
      delivery.url,
      {
        'Content-Type': 'application/json; charset=utf-8',
        'User-Agent': 'Studio-Pulse-Webhooks/1.0',
        'webhook-id': delivery.eventId,
        'webhook-timestamp': String(timestamp),
        'webhook-signature': await signWebhook(secrets, { id: delivery.eventId, timestamp, body }),
      },
      body,
      TIMEOUT_MS,
    );
    return outcome(answer.status, answer.retryAfter);
  } catch (error) {
    const code = error instanceof SendError ? error.code : 'network';
    // An address that isn't public won't become allowed by waiting.
    return { outcome: code === 'blocked_destination' ? 'failed' : 'retry', status: null, error: code, retryAfter: null };
  }
}

export interface DeliveryCounts {
  delivered: number;
  retry: number;
  failed: number;
  skipped: number;
}

/** Sends one claimed delivery and saves how it went. */
async function deliver(services: Services, delivery: WebhookDelivery): Promise<{ result: DeliveryResult; state: string }> {
  const result = await send(services, delivery);
  const state = await rpc(services.client, 'finish_integration_delivery', {
    p_id: delivery.id,
    p_token: delivery.token,
    p_outcome: result.outcome,
    p_status: result.status,
    p_error: result.error,
    p_retry_after: result.retryAfter,
  });
  return { result, state };
}

const claim = async (services: Services, args: { p_limit?: number; p_only?: string }) =>
  (await rpc(services.client, 'claim_webhook_deliveries', args)) as unknown as WebhookDelivery[];

/** Sends what is due. A receiver may see an event twice, never two IDs for it. */
export async function deliverWebhooks(services: Services, deadline: number): Promise<DeliveryCounts> {
  const counts: DeliveryCounts = { delivered: 0, retry: 0, failed: 0, skipped: 0 };
  let claimed = 0;
  await drain(
    PARALLEL,
    () => claimed < RUN_LIMIT && services.now() <= deadline,
    async (free) => {
      const rows = await claim(services, { p_limit: free });
      claimed += rows.length;
      return rows;
    },
    async (delivery) => {
      try {
        const { state } = await deliver(services, delivery);
        if (state in counts) counts[state as keyof DeliveryCounts] += 1;
      } catch {
        // The result wasn't saved. The claim runs out and the delivery is sent again with the same ID.
        counts.retry += 1;
      }
    },
  );
  return counts;
}

/** Sends this one delivery now. Null when a scheduled run was quicker, or the result wasn't saved. */
export async function deliverWebhook(services: Services, id: string): Promise<DeliveryResult | null> {
  const [delivery] = await claim(services, { p_only: id });
  if (!delivery) return null;
  return deliver(services, delivery).then(({ result }) => result, () => null);
}
