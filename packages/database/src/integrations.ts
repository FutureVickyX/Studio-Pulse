/** Phase 4B: the events a webhook or Slack channel can ask for (CHECK constraints in migration 17). */
export const INTEGRATION_EVENTS = [
  'project.created',
  'project.status_changed',
  'task.created',
  'task.assigned',
  'task.status_changed',
  'task.completed',
  'task.due_date_changed',
  'task.deleted',
  'milestone.created',
  'milestone.status_changed',
  'milestone.rescheduled',
  'milestone.archived',
  'milestone.restored',
  'deliverable.created',
  'deliverable.status_changed',
  'deliverable.rescheduled',
  'deliverable.archived',
  'deliverable.restored',
] as const;
export type IntegrationEvent = (typeof INTEGRATION_EVENTS)[number];

/** Encrypted personal and workspace connections (`integration_connections.provider`). */
export type IntegrationProvider = 'slack' | 'google_calendar' | 'figma';

/** One row of `integration_delivery_history`. */
export interface IntegrationDelivery {
  id: string;
  eventId: string;
  kind: IntegrationEvent | 'webhook.test';
  title: string | null;
  state: 'pending' | 'processing' | 'retry' | 'delivered' | 'failed' | 'skipped';
  attempts: number;
  status: number | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  nextAttemptAt: string | null;
}

/** The same rule as the CHECK on `webhook_endpoints.url`: a DNS name whose last label starts with a letter. */
const HOSTNAME = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
const INTERNAL_NAME = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|arpa|onion|test|invalid)$/;

/** The address as it is stored, or null when it isn't an allowed webhook address. */
export function normalizeWebhookUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') return null;
  if (url.hostname.length > 253 || !HOSTNAME.test(url.hostname) || INTERNAL_NAME.test(url.hostname)) return null;
  url.hash = '';
  return url.href.length <= 2048 ? url.href : null;
}
