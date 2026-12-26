import { ProviderError, describeFailure, inParallel, rpc } from './services';
import type { Services } from './services';
import { postSlackMessage } from './slack';
import { channelMessage, directMessage } from './slackMessages';
import type { SlackItem } from './slackMessages';
import { ConnectionError, useConnection } from './tokens';
import type { TokenCall } from './tokens';
import type { DeliveryCounts, DeliveryResult } from './webhooks';

const PARALLEL = 5;
const CLAIM_LIMIT = 100;

interface SlackDelivery extends SlackItem {
  id: string;
  token: string;
  connectionId: string;
  routeId: string | null;
  /** Null when the member unlinked their Slack account after it was queued. */
  channel: string | null;
}

type RouteProblem = 'channel_not_found' | 'not_in_channel' | 'is_archived' | 'restricted';

/** A channel this app can't post to until someone changes something in Slack. */
export function routeProblem(error: unknown): RouteProblem | null {
  if (!(error instanceof ProviderError) || error.reason !== 'rejected') return null;
  if (error.code === 'channel_not_found' || error.code === 'not_in_channel' || error.code === 'is_archived') return error.code;
  return error.code.startsWith('restricted_action') || error.code === 'no_permission' ? 'restricted' : null;
}

/** What due Slack deliveries say goes out as one message for each channel or person. */
export async function deliverSlack(services: Services, deadline: number): Promise<DeliveryCounts> {
  const counts: DeliveryCounts = { delivered: 0, retry: 0, failed: 0, skipped: 0 };
  const rows = (await rpc(services.client, 'claim_slack_deliveries', {
    p_limit: CLAIM_LIMIT,
  })) as unknown as SlackDelivery[];
  const groups = new Map<string, SlackDelivery[]>();
  for (const row of rows) {
    const key = `${row.connectionId}:${row.routeId ?? row.channel ?? row.id}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const connections = new Map<string, TokenCall>();
  const connection = (id: string) => {
    const known = connections.get(id) ?? useConnection(services, id);
    connections.set(id, known);
    return known;
  };

  const finish = (delivery: SlackDelivery, result: Omit<DeliveryResult, 'status'>) => {
    const save = () =>
      rpc(services.client, 'finish_integration_delivery', {
        p_id: delivery.id,
        p_token: delivery.token,
        p_outcome: result.outcome,
        p_error: result.error,
        p_retry_after: result.retryAfter,
      });
    // Slack can't recognise a repeat, so a message that went out must not be forgotten.
    return save().catch(save).catch(save);
  };

  await inParallel([...groups.values()], PARALLEL, async (group) => {
    const [first] = group;
    if (!first) return;
    let result: Omit<DeliveryResult, 'status'> = { outcome: 'delivered', error: null, retryAfter: null };
    let problem: RouteProblem | null = null;
    try {
      const { channel } = first;
      if (channel === null) throw new ProviderError('rejected', 'not_linked');
      // Sending it after its claim ran out could send it twice.
      if (services.now() > deadline) throw new ProviderError('retry', 'out_of_time');
      const words = first.routeId ? channelMessage : directMessage;
      await connection(first.connectionId)((accessToken) =>
        postSlackMessage(services.fetch, accessToken, channel, words(services.config.webUrl, group), services.now()),
      );
    } catch (error) {
      problem = routeProblem(error);
      const { code, retryAfter } = error instanceof ConnectionError ? { code: 'needs_reconnect', retryAfter: null } : describeFailure(error);
      const final = error instanceof ProviderError && error.reason === 'rejected';
      result = { outcome: final ? 'failed' : 'retry', error: code, retryAfter };
    }
    await Promise.all(
      group.map(async (delivery) => {
        try {
          const state = await finish(delivery, result);
          if (state in counts) counts[state as keyof DeliveryCounts] += 1;
        } catch {
          counts.retry += 1;
        }
      }),
    );
    if (problem && first.routeId) {
      await rpc(services.client, 'pause_slack_route', { p_route: first.routeId, p_code: problem }).catch(() => undefined);
    }
  });
  return counts;
}
