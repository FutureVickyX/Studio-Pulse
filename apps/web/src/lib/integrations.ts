/**
 * Settings › Integrations: what it reads, changes and says. Connecting an account and anything
 * else that needs a secret goes through the `integrations` Edge function, which checks the member
 * again. The rest are tables, read and written under row level security.
 */

import { INTEGRATION_EVENTS } from '@studio-pulse/database';
import type { IntegrationDelivery, IntegrationEvent, IntegrationProvider, StudioPulseClient, Tables } from '@studio-pulse/database';
import type { BadgeTone } from '@studio-pulse/ui';

import { fail, insertOnce } from './api';
import { NOTICE_LABELS } from './automation';
import { ProblemError, sentence, toProblem } from './errors';
import type { Problem, ProblemKind } from './errors';
import type { ProviderReturn } from './integrationReturn';
import type { Member } from './model';

export const integrationsKey = (workspaceId: string) => `ws:${workspaceId}:integrations:`;

// ---------------------------------------------------------------------------------------------
// The Edge function
// ---------------------------------------------------------------------------------------------

const KIND: Readonly<Record<string, ProblemKind>> = {
  session_not_found: 'session',
  '42501': 'permission',
  '23505': 'duplicate',
  '54000': 'blocked',
  not_configured: 'blocked',
  not_connected: 'blocked',
  needs_reconnect: 'blocked',
  channel_unavailable: 'blocked',
  file_unavailable: 'notFound',
  unexpected: 'unknown',
  provider_unavailable: 'unknown',
  provider_refused: 'unknown',
};

const NOT_SET_UP = 'Integrations aren’t set up on this server yet.';

/** The function's own errors are sentences for people. Anything else is explained here. */
export async function toIntegrationProblem(error: unknown): Promise<Problem> {
  const response = (error as { context?: unknown } | null)?.context;
  if (!(response instanceof Response)) {
    return { kind: 'network', message: 'Studio Pulse couldn’t reach its integrations service. Check your connection and try again.' };
  }
  const body: unknown = await response.json().catch(() => null);
  const told = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  if (typeof told?.code === 'string' && typeof told.message === 'string') {
    return { kind: KIND[told.code] ?? 'invalid', message: sentence(told.message), code: told.code };
  }
  if (response.status === 404) return { kind: 'blocked', message: NOT_SET_UP, code: 'not_configured' };
  return toProblem({ status: response.status });
}

async function ask<T>(client: StudioPulseClient, body: { action: string; [field: string]: unknown }): Promise<T> {
  const { data, error } = await client.functions.invoke<T>('integrations', { body });
  if (error || data === null) throw new ProblemError(await toIntegrationProblem(error));
  return data;
}

/** The providers whose app details this server has. */
export async function availableProviders(client: StudioPulseClient): Promise<ReadonlySet<IntegrationProvider>> {
  const { providers } = await ask<{ providers: IntegrationProvider[] }>(client, { action: 'status' });
  return new Set(providers);
}

export type ConnectPurpose = IntegrationProvider | 'slack_link';

/** The provider's own page, where the person allows or declines the connection. */
export async function connectAddress(client: StudioPulseClient, workspaceId: string, purpose: ConnectPurpose): Promise<string> {
  return (await ask<{ url: string }>(client, { action: 'connect', workspaceId, purpose })).url;
}

export function finishConnecting(client: StudioPulseClient, { state, code }: ProviderReturn) {
  return ask<{ purpose: ConnectPurpose; workspaceId: string }>(client, { action: 'complete', state, ...(code ? { code } : {}) });
}

export async function disconnect(client: StudioPulseClient, workspaceId: string, provider: IntegrationProvider): Promise<void> {
  await ask(client, { action: 'disconnect', workspaceId, provider });
}

// ---------------------------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------------------------

export const PROVIDERS: readonly IntegrationProvider[] = ['slack', 'google_calendar', 'figma'];
export const PROVIDER_NAME: Readonly<Record<IntegrationProvider, string>> = {
  slack: 'Slack', google_calendar: 'Google Calendar', figma: 'Figma',
};

export const CONNECTED_MESSAGE: Readonly<Record<ConnectPurpose, string>> = {
  slack: 'Slack is connected. Choose which channels get updates.',
  slack_link: 'Your Slack account is linked.',
  google_calendar: 'Google Calendar is connected. Choose what to add to it.',
  figma: 'Figma is connected.',
};

const WHAT: Readonly<Record<IntegrationProvider, string>> = {
  slack: 'Posts project updates in the channels you choose, and sends people their own reminders.',
  google_calendar: 'Adds the deadlines you choose to a calendar of its own. Only you use this connection, and it can’t see your other calendars.',
  figma: 'Shows the name and last edit of the Figma files linked to a project. Only you use this connection.',
};

export type Connection = Pick<
  Tables<'integration_connections'>,
  'id' | 'provider' | 'status' | 'error_code' | 'account_label' | 'connected_at' | 'last_success_at'
>;

/** This database doesn't have the integrations tables: the web app is newer than it. */
export const NEEDS_MIGRATION = 'Integrations need the latest database update. Ask the workspace owner to apply migration 17.';

function failTable(error: unknown): never {
  const code = (error as { code?: unknown }).code;
  if (code === 'PGRST205' || code === '42P01') {
    throw new ProblemError({ kind: 'blocked', message: NEEDS_MIGRATION, code: 'needs_migration' });
  }
  fail(error);
}

/** The workspace's Slack connection and the signed-in member's own ones: others aren't readable. */
export async function listConnections(client: StudioPulseClient, workspaceId: string): Promise<Connection[]> {
  const { data, error } = await client
    .from('integration_connections')
    .select('id, provider, status, error_code, account_label, connected_at, last_success_at')
    .eq('workspace_id', workspaceId);
  if (error) failTable(error);
  return data;
}

export interface ConnectionView {
  readonly state: 'connected' | 'broken' | 'off' | 'unavailable' | 'unknown';
  readonly tone: BadgeTone;
  readonly label: string;
  readonly note: string;
  readonly canConnect: boolean;
  readonly canDisconnect: boolean;
}

function whatBroke(name: string, code: Connection['error_code']): string {
  switch (code) {
    case 'revoked': return `Access was withdrawn in ${name}.`;
    case 'missing_scope': return `${name} no longer gives the permission Studio Pulse needs.`;
    case 'account_inactive': return `The ${name} account is no longer active.`;
    case 'unreadable': return 'This server can’t read the saved access any more.';
    default: return `${name} stopped accepting the saved access.`;
  }
}

/** `available` is undefined while, or when, the server's providers aren't known. */
export function describeConnection(
  provider: IntegrationProvider,
  connection: Connection | undefined,
  { available, admin }: { available: boolean | undefined; admin: boolean },
): ConnectionView {
  const name = PROVIDER_NAME[provider];
  const mayManage = provider !== 'slack' || admin;
  const askAdmin = mayManage ? '' : ' An owner or admin can connect it.';
  if (connection?.status === 'active') {
    return {
      state: 'connected', tone: 'success', label: 'Connected', note: connection.account_label ?? WHAT[provider],
      canConnect: false, canDisconnect: mayManage,
    };
  }
  if (connection?.status === 'needs_reconnect') {
    return {
      state: 'broken', tone: 'warning', label: 'Connect again',
      note: `${whatBroke(name, connection.error_code)} It’s paused until it’s connected again.${askAdmin}`,
      canConnect: mayManage && available === true, canDisconnect: mayManage,
    };
  }
  if (available === undefined) {
    return { state: 'unknown', tone: 'subtle', label: 'Not connected', note: WHAT[provider], canConnect: false, canDisconnect: false };
  }
  if (!available) {
    return {
      state: 'unavailable', tone: 'subtle', label: 'Not set up',
      note: `${WHAT[provider]} Whoever runs this server has to register Studio Pulse with ${name} first.`,
      canConnect: false, canDisconnect: false,
    };
  }
  return {
    state: 'off', tone: 'subtle', label: 'Not connected', note: `${WHAT[provider]}${askAdmin}`,
    canConnect: mayManage, canDisconnect: false,
  };
}

/** What stops, and what stays, when it is disconnected. */
export const DISCONNECT_NOTE: Readonly<Record<IntegrationProvider, string>> = {
  slack: 'Studio Pulse stops posting in Slack for everyone in this workspace. The channels and people you chose are kept, in case you connect the same Slack workspace again.',
  google_calendar: 'Studio Pulse stops updating your calendar. The calendar it made stays in Google Calendar, where you can delete it. Connecting again makes a new one if you choose another account.',
  figma: 'Details read with your access are removed from this workspace. The links stay. To withdraw access in Figma too, remove Studio Pulse from the connected apps in your Figma settings.',
};

// ---------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------

export const EVENT_GROUPS: readonly { readonly label: string; readonly events: readonly (readonly [IntegrationEvent, string])[] }[] = [
  { label: 'Projects', events: [['project.created', 'Created'], ['project.status_changed', 'Status changed']] },
  {
    label: 'Tasks',
    events: [
      ['task.created', 'Created'], ['task.assigned', 'Assigned'], ['task.status_changed', 'Status changed'],
      ['task.completed', 'Completed'], ['task.due_date_changed', 'Deadline changed'], ['task.deleted', 'Deleted'],
    ],
  },
  {
    label: 'Milestones',
    events: [
      ['milestone.created', 'Created'], ['milestone.status_changed', 'Status changed'], ['milestone.rescheduled', 'Date changed'],
      ['milestone.archived', 'Archived'], ['milestone.restored', 'Restored'],
    ],
  },
  {
    label: 'Deliverables',
    events: [
      ['deliverable.created', 'Created'], ['deliverable.status_changed', 'Status changed'], ['deliverable.rescheduled', 'Date changed'],
      ['deliverable.archived', 'Archived'], ['deliverable.restored', 'Restored'],
    ],
  },
];

const EVENT_LABEL: ReadonlyMap<string, string> = new Map(
  EVENT_GROUPS.flatMap(({ label, events }) => events.map(([event, what]) => [event, `${label.slice(0, -1)} ${what.toLowerCase()}`] as const)),
);

export function eventLabel(kind: string): string {
  return kind === 'webhook.test' ? 'Test' : (EVENT_LABEL.get(kind) ?? kind);
}

export const SUGGESTED_EVENTS: readonly IntegrationEvent[] = [
  'project.status_changed', 'task.completed', 'milestone.status_changed', 'deliverable.status_changed',
];

/** In the catalogue's order, so two people choosing the same events store the same list. */
export function withEvents(chosen: readonly string[], events: readonly string[], on: boolean): IntegrationEvent[] {
  return INTEGRATION_EVENTS.filter((event) => (events.includes(event) ? on : chosen.includes(event)));
}

export function describeEvents(events: readonly string[]): string {
  if (events.length === INTEGRATION_EVENTS.length) return 'All events';
  const [only] = events;
  return events.length === 1 && only ? eventLabel(only) : `${events.length} events`;
}

// ---------------------------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------------------------

export type Webhook = Pick<
  Tables<'webhook_endpoints'>,
  'id' | 'name' | 'url' | 'events' | 'project_id' | 'active' | 'paused_reason' | 'last_success_at' | 'last_failure_at' | 'created_by'
>;
export type WebhookFields = Pick<Webhook, 'name' | 'url' | 'events' | 'project_id'>;

export const WEBHOOK_URL_RULE = 'Use an https address on the public internet, without a port, a password or an IP address.';

export async function listWebhooks(client: StudioPulseClient, workspaceId: string): Promise<Webhook[]> {
  const { data, error } = await client
    .from('webhook_endpoints')
    .select('id, name, url, events, project_id, active, paused_reason, last_success_at, last_failure_at, created_by')
    .eq('workspace_id', workspaceId)
    .order('created_at')
    .order('id');
  if (error) failTable(error);
  return data;
}

/**
 * Who added a webhook. It belongs to the workspace and goes on without them, so owners should see
 * when that person has left or isn't an admin any more. Null until the members are known.
 */
export function webhookAuthor(createdBy: string | null, members: readonly Member[]): string | null {
  if (members.length === 0) return null;
  const author = members.find(({ userId }) => userId === createdBy);
  if (!author) return 'added by someone who has left';
  return author.role === 'member' ? `added by ${author.displayName}, no longer an admin` : `added by ${author.displayName}`;
}

/** The signing secret is in the answer, this once. */
export async function createWebhook(client: StudioPulseClient, workspaceId: string, id: string, fields: WebhookFields): Promise<string> {
  const { name, url, events, project_id: projectId } = fields;
  return (await ask<{ secret: string }>(client, { action: 'create_webhook', workspaceId, id, name, url, events, projectId })).secret;
}

export async function updateWebhook(client: StudioPulseClient, id: string, patch: Partial<WebhookFields & { active: boolean }>): Promise<void> {
  const { error, count } = await client.from('webhook_endpoints').update(patch, { count: 'exact' }).eq('id', id);
  if (error) fail(error);
  if (count === 0) fail({ code: '42501' });
}

export async function deleteWebhook(client: StudioPulseClient, id: string): Promise<void> {
  const { error } = await client.from('webhook_endpoints').delete().eq('id', id);
  if (error) fail(error);
}

/** The previous secret is still used beside the new one for 24 hours. */
export async function newWebhookSecret(client: StudioPulseClient, endpointId: string): Promise<string> {
  return (await ask<{ secret: string }>(client, { action: 'rotate_webhook', endpointId })).secret;
}

export type TestResult = Pick<IntegrationDelivery, 'status' | 'error'> & { readonly delivered: boolean | null };

export async function testWebhook(client: StudioPulseClient, endpointId: string): Promise<TestResult> {
  return { status: null, error: null, ...(await ask<Partial<TestResult> & Pick<TestResult, 'delivered'>>(client, { action: 'test_webhook', endpointId })) };
}

export interface DestinationState {
  readonly tone: BadgeTone;
  readonly label: string;
  /** What to do about it, when something is wrong. */
  readonly note: string | null;
}

export function webhookState(webhook: Pick<Webhook, 'active' | 'paused_reason'>): DestinationState {
  if (webhook.active) return { tone: 'success', label: 'On', note: null };
  switch (webhook.paused_reason) {
    case 'gone':
      return { tone: 'warning', label: 'Stopped', note: 'The address answered that it’s gone (410). Resume it once it’s back.' };
    case 'failing':
      return { tone: 'warning', label: 'Stopped', note: 'Three events in a row couldn’t be delivered. Fix the address, then resume it.' };
    default:
      return { tone: 'subtle', label: 'Paused', note: null };
  }
}

// ---------------------------------------------------------------------------------------------
// Deliveries
// ---------------------------------------------------------------------------------------------

export async function listDeliveries(
  client: StudioPulseClient,
  of: { readonly endpointId: string } | { readonly routeId: string },
): Promise<IntegrationDelivery[]> {
  const { data, error } = await client.rpc('integration_delivery_history', 'endpointId' in of
    ? { p_endpoint_id: of.endpointId } : { p_route_id: of.routeId });
  if (error) fail(error);
  return data as unknown as IntegrationDelivery[];
}

export async function resendDelivery(client: StudioPulseClient, deliveryId: string): Promise<void> {
  const { error } = await client.rpc('resend_webhook_delivery', { p_delivery_id: deliveryId });
  if (error) fail(error);
}

const WHY: Readonly<Record<string, string>> = {
  gone: 'The address answered that it’s gone (410).',
  redirect: 'The address sends visitors somewhere else. Use the final address.',
  blocked_destination: 'The address doesn’t lead to the public internet.',
  dns_failed: 'The address couldn’t be found.',
  timeout: 'The address didn’t answer in time.',
  network: 'The connection failed.',
  invalid_response: 'The answer couldn’t be read.',
  unreadable_secret: 'This server can’t read the signing secret.',
  paused: 'It was paused before this was sent.',
  expired: 'It waited too long to be sent.',
  interrupted: 'Sending was interrupted too often.',
  needs_reconnect: 'Slack has to be connected again.',
  channel_not_found: 'Slack can’t find the channel.',
  not_in_channel: 'Studio Pulse isn’t in the channel.',
  is_archived: 'The channel is archived.',
  rate_limited: 'Slack asked to slow down.',
  provider_unavailable: 'Slack wasn’t answering.',
  not_linked: 'The person’s Slack account isn’t linked any more.',
};

/** Why it wasn't delivered. A code without words of its own is shown, for whoever looks into it. */
export function describeFailure({ status, error }: Pick<IntegrationDelivery, 'status' | 'error'>): string {
  if (error === 'http_error' && status !== null) return `The address answered with ${status}.`;
  return WHY[error ?? ''] ?? (error ? `It was refused (${error}).` : 'It wasn’t delivered.');
}

const DELIVERY: Readonly<Record<IntegrationDelivery['state'], Omit<DestinationState, 'note'>>> = {
  pending: { tone: 'info', label: 'Waiting' },
  processing: { tone: 'info', label: 'Sending' },
  retry: { tone: 'warning', label: 'Trying again' },
  delivered: { tone: 'success', label: 'Delivered' },
  failed: { tone: 'danger', label: 'Failed' },
  skipped: { tone: 'subtle', label: 'Not sent' },
};

export function describeDelivery(delivery: Pick<IntegrationDelivery, 'state' | 'status' | 'error'>): DestinationState {
  const failing = delivery.state === 'retry' || delivery.state === 'failed' || delivery.state === 'skipped';
  return { ...DELIVERY[delivery.state], note: failing ? describeFailure(delivery) : null };
}

/** The database refuses one that is still on its way. */
export function canResend(delivery: Pick<IntegrationDelivery, 'state'>): boolean {
  return delivery.state === 'delivered' || delivery.state === 'failed' || delivery.state === 'skipped';
}

// ---------------------------------------------------------------------------------------------
// Slack
// ---------------------------------------------------------------------------------------------

export type SlackRoute = Pick<
  Tables<'slack_routes'>,
  'id' | 'channel_id' | 'channel_name' | 'events' | 'project_id' | 'active' | 'error_code' | 'last_success_at'
>;
export type SlackRouteFields = Pick<SlackRoute, 'channel_id' | 'channel_name' | 'events' | 'project_id'>;
export interface SlackChannel { readonly id: string; readonly name: string }

export async function listSlackRoutes(client: StudioPulseClient, workspaceId: string): Promise<SlackRoute[]> {
  const { data, error } = await client
    .from('slack_routes')
    .select('id, channel_id, channel_name, events, project_id, active, error_code, last_success_at')
    .eq('workspace_id', workspaceId)
    .order('created_at')
    .order('id');
  if (error) failTable(error);
  return data;
}

/** Public channels only. `more` when the Slack workspace has more than are read. */
export function listSlackChannels(client: StudioPulseClient, workspaceId: string) {
  return ask<{ channels: SlackChannel[]; more: boolean }>(client, { action: 'slack_channels', workspaceId });
}

export async function createSlackRoute(client: StudioPulseClient, workspaceId: string, userId: string, id: string, fields: SlackRouteFields): Promise<void> {
  await insertOnce(
    () => client.from('slack_routes').insert({ ...fields, id, workspace_id: workspaceId, created_by: userId }).select('id').single(),
    () => client.from('slack_routes').select('id').eq('id', id).single(),
  );
}

export async function updateSlackRoute(client: StudioPulseClient, id: string, patch: Partial<SlackRouteFields & { active: boolean }>): Promise<void> {
  const { error, count } = await client.from('slack_routes').update(patch, { count: 'exact' }).eq('id', id);
  if (error) fail(error);
  if (count === 0) fail({ code: '42501' });
}

export async function deleteSlackRoute(client: StudioPulseClient, id: string): Promise<void> {
  const { error } = await client.from('slack_routes').delete().eq('id', id);
  if (error) fail(error);
}

export async function testSlackRoute(client: StudioPulseClient, routeId: string): Promise<void> {
  await ask(client, { action: 'test_slack', routeId });
}

/** The channel typed as people write it, "#design" or "design", if it is in the list. */
export function findChannel(channels: readonly SlackChannel[], typed: string): SlackChannel | undefined {
  const name = typed.trim().replace(/^#/, '').toLowerCase();
  return channels.find((channel) => channel.name.toLowerCase() === name);
}

const ROUTE_PROBLEM: Readonly<Record<string, string>> = {
  channel_not_found: 'Slack can’t find this channel. It may have been deleted or made private.',
  not_in_channel: 'Studio Pulse isn’t in this channel. Add it there, then resume.',
  is_archived: 'This channel is archived in Slack.',
  restricted: 'Slack doesn’t let apps post in this channel.',
};

export function routeState(route: Pick<SlackRoute, 'active' | 'error_code'>): DestinationState {
  if (route.active) return { tone: 'success', label: 'On', note: null };
  return route.error_code
    ? { tone: 'warning', label: 'Stopped', note: ROUTE_PROBLEM[route.error_code] ?? null }
    : { tone: 'subtle', label: 'Paused', note: null };
}

/** Notices in the order the app lists them, and what each is called there. */
export const NOTICE_KINDS = Object.entries(NOTICE_LABELS) as readonly (readonly [string, string])[];

/** Null when the member hasn't linked a Slack account. */
export async function readSlackLink(client: StudioPulseClient, workspaceId: string, userId: string): Promise<{ readonly kinds: string[] } | null> {
  const { data, error } = await client.from('slack_links').select('kinds').eq('workspace_id', workspaceId).eq('user_id', userId).maybeSingle();
  if (error) failTable(error);
  return data;
}

export async function saveSlackKinds(client: StudioPulseClient, workspaceId: string, userId: string, kinds: string[]): Promise<void> {
  const { error, count } = await client.from('slack_links').update({ kinds }, { count: 'exact' }).eq('workspace_id', workspaceId).eq('user_id', userId);
  if (error) fail(error);
  if (count === 0) fail({ code: 'P0002', message: 'Your Slack account isn’t linked any more. Link it again.' });
}

export async function unlinkSlack(client: StudioPulseClient, workspaceId: string, userId: string): Promise<void> {
  const { error } = await client.from('slack_links').delete().eq('workspace_id', workspaceId).eq('user_id', userId);
  if (error) fail(error);
}

// ---------------------------------------------------------------------------------------------
// Google Calendar
// ---------------------------------------------------------------------------------------------

export type CalendarChoice = Pick<Tables<'calendar_sync_settings'>, 'tasks' | 'milestones' | 'project_ids'>;
export const CALENDAR_DEFAULTS: CalendarChoice = { tasks: 'mine', milestones: true, project_ids: null };
export const CALENDAR_TASKS: readonly { readonly value: CalendarChoice['tasks']; readonly label: string }[] = [
  { value: 'mine', label: 'Tasks assigned to me' }, { value: 'all', label: 'Every task' }, { value: 'none', label: 'No tasks' },
];
export const CALENDAR_PROJECTS_MAX = 200;

/** Null until something is chosen: nothing is added to the calendar before that. */
export async function readCalendarChoice(client: StudioPulseClient, workspaceId: string, userId: string): Promise<CalendarChoice | null> {
  const { data, error } = await client
    .from('calendar_sync_settings').select('tasks, milestones, project_ids').eq('workspace_id', workspaceId).eq('user_id', userId).maybeSingle();
  if (error) failTable(error);
  return data;
}

export async function saveCalendarChoice(client: StudioPulseClient, workspaceId: string, userId: string, choice: CalendarChoice): Promise<void> {
  // Not an upsert: members may not update the columns that say whose row it is.
  const change = () => client.from('calendar_sync_settings').update(choice, { count: 'exact' }).eq('workspace_id', workspaceId).eq('user_id', userId);
  const changed = await change();
  if (changed.error) fail(changed.error);
  if (changed.count !== 0) return;
  const added = await client.from('calendar_sync_settings').insert({ ...choice, workspace_id: workspaceId, user_id: userId });
  // Another tab added it in between.
  const last = added.error?.code === '23505' ? await change() : added;
  if (last.error) fail(last.error);
}

export function sameCalendarChoice(a: CalendarChoice, b: CalendarChoice): boolean {
  const ids = (choice: CalendarChoice) => (choice.project_ids ? [...choice.project_ids].sort().join() : null);
  return a.tasks === b.tasks && a.milestones === b.milestones && ids(a) === ids(b);
}

// ---------------------------------------------------------------------------------------------
// Figma
// ---------------------------------------------------------------------------------------------

export type FigmaFile = Pick<Tables<'figma_files'>, 'resource_id' | 'name' | 'editor_type' | 'last_edited_at' | 'status' | 'fetched_at'>;

export async function listFigmaFiles(client: StudioPulseClient, projectId: string): Promise<FigmaFile[]> {
  const { data, error } = await client
    .from('figma_files')
    .select('resource_id, name, editor_type, last_edited_at, status, fetched_at, project_resources!inner(project_id)')
    .eq('project_resources.project_id', projectId);
  if (error) failTable(error);
  return data;
}

export async function readFigmaDetails(client: StudioPulseClient, resourceId: string): Promise<void> {
  await ask(client, { action: 'figma_details', resourceId });
}

const EDITOR: Readonly<Record<string, string>> = {
  figma: 'Design file', figjam: 'FigJam board', slides: 'Slides', buzz: 'Buzz file', sites: 'Site', make: 'Make file',
};

export function describeFigmaFile(file: FigmaFile, relative: (iso: string) => string): string {
  if (file.status === 'unavailable') return `“${file.name}” can’t be opened in Figma any more`;
  return [
    `“${file.name}”`,
    EDITOR[file.editor_type ?? ''] ?? 'Figma file',
    file.last_edited_at ? `edited ${relative(file.last_edited_at)}` : null,
  ].filter(Boolean).join(' · ');
}
