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
