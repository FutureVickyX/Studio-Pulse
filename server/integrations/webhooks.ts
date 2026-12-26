import { signWebhook } from './crypto';
import { SendError, postToPublicHost } from './network';
import { inParallel, rpc } from './services';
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
    if (delivery.previousSecret) secrets.push(await openSecret(services, delivery.endpointId, delivery.previousSecret));
  } catch {
    // Most likely this server's encryption key, which its operator can put right in the meantime.
    return { outcome: 'retry', status: null, error: 'unreadable_secret', retryAfter: null };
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

/** Sends what is due, or only the delivery `only`. A receiver may see an event twice, never two IDs for it. */
export async function deliverWebhooks(
  services: Services,
  only?: string,
): Promise<{ counts: DeliveryCounts; results: DeliveryResult[] }> {
  const counts: DeliveryCounts = { delivered: 0, retry: 0, failed: 0, skipped: 0 };
  const results: DeliveryResult[] = [];
  const rows = (await rpc(services.client, 'claim_webhook_deliveries', {
    p_only: only ?? null,
  })) as unknown as WebhookDelivery[];
  await inParallel(rows, PARALLEL, async (delivery) => {
    try {
      const result = await send(services, delivery);
      const state = await rpc(services.client, 'finish_integration_delivery', {
        p_id: delivery.id,
        p_token: delivery.token,
        p_outcome: result.outcome,
        p_status: result.status,
        p_error: result.error,
        p_retry_after: result.retryAfter,
      });
      results.push(result);
      if (state in counts) counts[state as keyof DeliveryCounts] += 1;
    } catch {
      // The result wasn't saved. The claim runs out and the delivery is sent again with the same ID.
      counts.retry += 1;
    }
  });
  return { counts, results };
}
