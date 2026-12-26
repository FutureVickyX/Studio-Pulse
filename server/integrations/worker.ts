import { syncCalendars } from './calendarSync';
import { refreshFigmaFiles } from './figmaFiles';
import { rpc } from './services';
import type { Services } from './services';
import { deliverSlack } from './slackDelivery';
import { revokeRemovedTokens } from './tokens';
import { deliverWebhooks } from './webhooks';

/** No new requests after this long, so a run ends well before the next one starts. */
const BUDGET_MS = 25_000;

const respond = (status: number, body: object) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * Runs every minute, called by the scheduler with the key Phase 3's automation worker already uses.
 * It is a function of its own, so a slow provider can't delay reminders and summaries.
 */
export function createIntegrationWorker(connect: () => Promise<Services | null>) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') return respond(405, { error: 'method_not_allowed' });
    const credential = request.headers.get('Authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    if (!credential) return respond(401, { error: 'unauthorized' });
    try {
      const services = await connect();
      if (!services) return respond(503, { error: 'not_configured' });
      if ((await rpc(services.client, 'authorize_automation_worker', { p_credential: credential })) !== true) {
        return respond(401, { error: 'unauthorized' });
      }
      const deadline = services.now() + BUDGET_MS;
      // Side by side, and each on its own: one provider's bad day stays with that provider.
      const stages = {
        webhooks: deliverWebhooks(services).then(({ counts }) => counts),
        slack: deliverSlack(services, deadline),
        calendar: syncCalendars(services, deadline),
        figma: refreshFigmaFiles(services, deadline),
        revoked: revokeRemovedTokens(services),
        upkeep: rpc(services.client, 'purge_integrations', undefined as never).then(() => 'ok'),
      };
      const settled = await Promise.allSettled(Object.values(stages));
      const report = Object.fromEntries(
        Object.keys(stages).map((name, index) => {
          const result = settled[index];
          return [name, result?.status === 'fulfilled' ? result.value : 'failed'];
        }),
      );
      // One line for each run, with counts only: no IDs, addresses, titles or tokens.
      console.log(JSON.stringify({ event: 'integration_run', ...report }));
      return respond(settled.some(({ status }) => status === 'rejected') ? 503 : 200, report);
    } catch {
      return respond(503, { error: 'temporarily_unavailable' });
    }
  };
}
