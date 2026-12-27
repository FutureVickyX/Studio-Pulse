import { ProviderError, RUN_LIMIT, describeFailure, drain, rpc } from './services';
import type { Services } from './services';
import { postSlackMessage } from './slack';
import { channelMessage, directMessage } from './slackMessages';
import type { SlackItem } from './slackMessages';
import { ConnectionError, useConnection } from './tokens';
import type { TokenCall } from './tokens';
import type { DeliveryCounts, DeliveryResult } from './webhooks';

const PARALLEL = 5;

interface SlackDelivery extends SlackItem {
  id: string;
  token: string;
  connectionId: string;
  eventId: string | null;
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

/** What is due for a channel or a person, as one claim gives it: one message. */
async function claimMessages(services: Services, limit: number): Promise<SlackDelivery[][]> {
  const rows = (await rpc(services.client, 'claim_slack_deliveries', { p_limit: limit })) as unknown as SlackDelivery[];
  const messages = new Map<string, SlackDelivery[]>();
  for (const row of rows) {
    const key = `${row.connectionId}:${row.channel}`;
    messages.set(key, [...(messages.get(key) ?? []), row]);
  }
  return [...messages.values()];
}

/** Sends what is due, one message at a time for each channel or person. */
export async function deliverSlack(services: Services, deadline: number): Promise<DeliveryCounts> {
  const counts: DeliveryCounts = { delivered: 0, retry: 0, failed: 0, skipped: 0 };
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

  let claimed = 0;
  const open = () => claimed < RUN_LIMIT && services.now() <= deadline;
  const claim = async (free: number) => {
    const groups = await claimMessages(services, free);
    claimed += groups.reduce((sum, group) => sum + group.length, 0);
    return groups;
  };
  await drain(PARALLEL, open, claim, async (group) => {
    const [first] = group;
    if (!first) return;
    let result: Omit<DeliveryResult, 'status'> = { outcome: 'delivered', error: null, retryAfter: null };
    let problem: RouteProblem | null = null;
    try {
      const { channel } = first;
      if (channel === null) throw new ProviderError('rejected', 'not_linked');
      const words = first.routeId ? channelMessage : directMessage;
      // A channel can be chosen twice, for every project and for one of them.
      const lines = group.filter((row, index) => row.eventId === null || group.findIndex((other) => other.eventId === row.eventId) === index);
      await connection(first.connectionId)((accessToken) =>
        postSlackMessage(services.fetch, accessToken, channel, words(services.config.webUrl, lines), services.now()),
      );
    } catch (error) {
      problem = routeProblem(error);
      const { code, retryAfter } = error instanceof ConnectionError ? { code: 'needs_reconnect', retryAfter: null } : describeFailure(error);
      const final = error instanceof ProviderError && error.reason === 'rejected';
      result = { outcome: final ? 'failed' : 'retry', error: code, retryAfter };
    }
    // Before the group is finished: its channel is free from then on, and the next claim would take more for it.
    if (problem) {
      for (const route of new Set(group.map((row) => row.routeId))) {
        if (route) await rpc(services.client, 'pause_slack_route', { p_route: route, p_code: problem }).catch(() => undefined);
      }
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
  });
  return counts;
}
