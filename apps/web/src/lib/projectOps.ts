/**
 * Reads and writes of project operations (Phase 4A), through the user's RLS-checked session, with
 * the conventions of lib/api.ts: idempotent creates (`insertOnce`), version-checked updates of
 * milestones, deliverables and resources (`Versioned`), and lists read in a fixed order.
 *
 * Client reports are built and stored only by the database (`preview_project_report`,
 * `publish_project_report`); share links are created and revoked only through their RPCs, and a
 * link's token is returned once, by `createReportLink`. No function here reads a token hash.
 */

import type { Json, StudioPulseClient, TablesInsert, TablesUpdate } from '@studio-pulse/database';

import { PAGE_ROWS, fail, insertOnce, list, listAll, must, newId, settleUnmatched } from './api';
import type { Versioned } from './api';
import { asProblem, isTimeZoneProblem } from './errors';
import { compareDeliverables, compareItems, compareMilestones } from './projectModel';
import type {
  Deliverable,
  DeliverableItem,
  DeliverableTask,
  Milestone,
  MilestoneTask,
  ProjectActivity,
  ReportLink,
  ReportSummary,
  Resource,
} from './projectModel';

/** Ids per `in.(…)` filter: keeps each request URL short. */
const IDS_PER_REQUEST = 100;

async function inChunks<T>(ids: readonly string[], read: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const rows: T[] = [];
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += IDS_PER_REQUEST) rows.push(...(await read(unique.slice(i, i + IDS_PER_REQUEST))));
  return rows;
}

async function deleteCounted(run: PromiseLike<{ error: unknown; count: number | null }>): Promise<void> {
  const { error, count } = await run;
  if (error) fail(error);
  if (count === 0) fail({ code: '42501' });
}

// ---------------------------------------------------------------------------------------------
// Milestones
// ---------------------------------------------------------------------------------------------

/** Every milestone of the project, archived ones included, in the planned order. */
export async function listMilestones(client: StudioPulseClient, projectId: string): Promise<Milestone[]> {
  const rows = await listAll((from, to) =>
    client.from('project_milestones').select('*').eq('project_id', projectId).order('created_at').order('id').range(from, to),
  );
  return rows.sort(compareMilestones);
}

export type MilestoneInput = Pick<
  TablesInsert<'project_milestones'>,
  'workspace_id' | 'project_id' | 'title' | 'description' | 'internal_notes' | 'status' | 'target_date' | 'owner_id' | 'position'
>;

export function createMilestone(client: StudioPulseClient, input: MilestoneInput, userId: string, id = newId()): Promise<Milestone> {
  return insertOnce(
    () => client.from('project_milestones').insert({ ...input, id, created_by: userId }).select('*').single(),
    () => client.from('project_milestones').select('*').eq('id', id).single(),
  );
}

export type MilestonePatch = Pick<
  TablesUpdate<'project_milestones'>,
  'title' | 'description' | 'internal_notes' | 'status' | 'target_date' | 'owner_id' | 'archived_at'
>;

export async function updateMilestone(client: StudioPulseClient, id: string, version: number, patch: MilestonePatch): Promise<Versioned<Milestone>> {
  const row = await client.from('project_milestones').update(patch).eq('id', id).eq('version', version).select('*').maybeSingle();
  if (row.error) fail(row.error);
  if (row.data) return { status: 'saved', row: row.data };
  const current = await client.from('project_milestones').select('*').eq('id', id).maybeSingle();
  if (current.error) fail(current.error);
  return settleUnmatched(current.data, version);
}

/** `ids` lists every active milestone of the project in the new order (40001 when that list is stale). */
export async function reorderMilestones(client: StudioPulseClient, projectId: string, ids: readonly string[]): Promise<void> {
  const { error } = await client.rpc('reorder_project_milestones', { p_project_id: projectId, p_milestone_ids: [...ids] });
  if (error) fail(error);
}

export async function listMilestoneTasks(client: StudioPulseClient, milestoneIds: readonly string[]): Promise<MilestoneTask[]> {
  return inChunks(milestoneIds, (chunk) =>
    listAll((from, to) =>
      client.from('project_milestone_tasks').select('*').in('milestone_id', chunk).order('milestone_id').order('task_id').range(from, to),
    ),
  );
}

// ---------------------------------------------------------------------------------------------
// Deliverables, their task links and checklists
// ---------------------------------------------------------------------------------------------

export async function listDeliverables(client: StudioPulseClient, projectId: string): Promise<Deliverable[]> {
  const rows = await listAll((from, to) =>
    client.from('project_deliverables').select('*').eq('project_id', projectId).order('created_at').order('id').range(from, to),
  );
  return rows.sort(compareDeliverables);
}

export type DeliverableInput = Pick<
  TablesInsert<'project_deliverables'>,
  'workspace_id' | 'project_id' | 'milestone_id' | 'title' | 'description' | 'status' | 'owner_id' | 'due_date' | 'delivery_url'
>;

export function createDeliverable(client: StudioPulseClient, input: DeliverableInput, userId: string, id = newId()): Promise<Deliverable> {
  return insertOnce(
    () => client.from('project_deliverables').insert({ ...input, id, created_by: userId }).select('*').single(),
    () => client.from('project_deliverables').select('*').eq('id', id).single(),
  );
}

export type DeliverablePatch = Pick<
  TablesUpdate<'project_deliverables'>,
  'milestone_id' | 'title' | 'description' | 'status' | 'owner_id' | 'due_date' | 'delivery_url' | 'archived_at'
>;

export async function updateDeliverable(
  client: StudioPulseClient,
  id: string,
  version: number,
  patch: DeliverablePatch,
): Promise<Versioned<Deliverable>> {
  const row = await client.from('project_deliverables').update(patch).eq('id', id).eq('version', version).select('*').maybeSingle();
  if (row.error) fail(row.error);
  if (row.data) return { status: 'saved', row: row.data };
  const current = await client.from('project_deliverables').select('*').eq('id', id).maybeSingle();
  if (current.error) fail(current.error);
  return settleUnmatched(current.data, version);
}

export async function listDeliverableTasks(client: StudioPulseClient, deliverableIds: readonly string[]): Promise<DeliverableTask[]> {
  return inChunks(deliverableIds, (chunk) =>
    listAll((from, to) =>
      client.from('project_deliverable_tasks').select('*').in('deliverable_id', chunk).order('deliverable_id').order('task_id').range(from, to),
    ),
  );
}

export async function listDeliverableItems(client: StudioPulseClient, deliverableIds: readonly string[]): Promise<DeliverableItem[]> {
  const rows = await inChunks(deliverableIds, (chunk) =>
    listAll((from, to) =>
      client.from('project_deliverable_items').select('*').in('deliverable_id', chunk).order('created_at').order('id').range(from, to),
    ),
  );
  return rows.sort(compareItems);
}

export function addDeliverableItem(
  client: StudioPulseClient,
  input: { workspaceId: string; deliverableId: string; title: string; position: number },
  userId: string,
  id = newId(),
): Promise<DeliverableItem> {
  return insertOnce(
    () =>
      client
        .from('project_deliverable_items')
        .insert({ id, workspace_id: input.workspaceId, deliverable_id: input.deliverableId, title: input.title, position: input.position, created_by: userId })
        .select('*')
        .single(),
    () => client.from('project_deliverable_items').select('*').eq('id', id).single(),
  );
}

export async function updateDeliverableItem(
  client: StudioPulseClient,
  id: string,
  patch: Pick<TablesUpdate<'project_deliverable_items'>, 'title' | 'done' | 'position'>,
): Promise<DeliverableItem> {
  const result = await client.from('project_deliverable_items').update(patch).eq('id', id).select('*').maybeSingle();
  if (result.error) fail(result.error);
  if (!result.data) fail({ code: '42501' });
  return result.data;
}

export function deleteDeliverableItem(client: StudioPulseClient, id: string): Promise<void> {
  return deleteCounted(client.from('project_deliverable_items').delete({ count: 'exact' }).eq('id', id));
}

// ---------------------------------------------------------------------------------------------
// Task links (milestones and deliverables): applied as the difference from what is linked now
// ---------------------------------------------------------------------------------------------

export type LinkTarget = { readonly kind: 'milestone'; readonly id: string } | { readonly kind: 'deliverable'; readonly id: string };

/**
 * Link exactly `taskIds` to the milestone or deliverable: add the missing links, remove the others.
 * A link that already exists (someone added it meanwhile) is fine; so is one already removed.
 */
export async function setLinkedTasks(
  client: StudioPulseClient,
  workspaceId: string,
  target: LinkTarget,
  current: readonly string[],
  taskIds: readonly string[],
): Promise<void> {
  const wanted = new Set(taskIds);
  const existing = new Set(current);
  const add = [...wanted].filter((id) => !existing.has(id));
  const remove = [...existing].filter((id) => !wanted.has(id));
  for (let i = 0; i < add.length; i += IDS_PER_REQUEST) {
    const chunk = add.slice(i, i + IDS_PER_REQUEST);
    const { error } =
      target.kind === 'milestone'
        ? await client
            .from('project_milestone_tasks')
            .upsert(chunk.map((task_id) => ({ workspace_id: workspaceId, milestone_id: target.id, task_id })), { ignoreDuplicates: true })
        : await client
            .from('project_deliverable_tasks')
            .upsert(chunk.map((task_id) => ({ workspace_id: workspaceId, deliverable_id: target.id, task_id })), { ignoreDuplicates: true });
    if (error) fail(error);
  }
  for (let i = 0; i < remove.length; i += IDS_PER_REQUEST) {
    const chunk = remove.slice(i, i + IDS_PER_REQUEST);
    const { error } =
      target.kind === 'milestone'
        ? await client.from('project_milestone_tasks').delete().eq('milestone_id', target.id).in('task_id', chunk)
        : await client.from('project_deliverable_tasks').delete().eq('deliverable_id', target.id).in('task_id', chunk);
    if (error) fail(error);
  }
}

// ---------------------------------------------------------------------------------------------
// Resources
// ---------------------------------------------------------------------------------------------

/** Newest first. Read in creation order (an edit changes nothing the order depends on). */
export async function listResources(client: StudioPulseClient, projectId: string): Promise<Resource[]> {
  const rows = await listAll((from, to) =>
    client.from('project_resources').select('*').eq('project_id', projectId).order('created_at').order('id').range(from, to),
  );
  return rows.reverse();
}

export type ResourceInput = Pick<TablesInsert<'project_resources'>, 'workspace_id' | 'project_id' | 'title' | 'url' | 'kind' | 'description'>;

export function createResource(client: StudioPulseClient, input: ResourceInput, userId: string, id = newId()): Promise<Resource> {
  return insertOnce(
    () => client.from('project_resources').insert({ ...input, id, created_by: userId }).select('*').single(),
    () => client.from('project_resources').select('*').eq('id', id).single(),
  );
}

export type ResourcePatch = Pick<TablesUpdate<'project_resources'>, 'title' | 'url' | 'kind' | 'description'>;

export async function updateResource(client: StudioPulseClient, id: string, version: number, patch: ResourcePatch): Promise<Versioned<Resource>> {
  const row = await client.from('project_resources').update(patch).eq('id', id).eq('version', version).select('*').maybeSingle();
  if (row.error) fail(row.error);
  if (row.data) return { status: 'saved', row: row.data };
  const current = await client.from('project_resources').select('*').eq('id', id).maybeSingle();
  if (current.error) fail(current.error);
  return settleUnmatched(current.data, version);
}

export function deleteResource(client: StudioPulseClient, id: string): Promise<void> {
  return deleteCounted(client.from('project_resources').delete({ count: 'exact' }).eq('id', id));
}

// ---------------------------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------------------------

/** The newest `limit` events of the project (at most one page of the API). */
export async function listActivity(client: StudioPulseClient, projectId: string, limit: number): Promise<ProjectActivity[]> {
  const rows = await client
    .from('project_activity')
    .select('*')
    .eq('project_id', projectId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(Math.max(1, Math.min(PAGE_ROWS, Math.floor(limit))));
  return list(rows);
}

/**
 * Every event about one milestone, deliverable or resource, oldest first (a deliverable's
 * completion history). Read within the project so the project's activity index serves it.
 */
export async function listSubjectActivity(client: StudioPulseClient, projectId: string, subjectId: string): Promise<ProjectActivity[]> {
  return listAll((from, to) =>
    client
      .from('project_activity')
      .select('*')
      .eq('project_id', projectId)
      .eq('subject_id', subjectId)
      .order('created_at')
      .order('id')
      .range(from, to),
  );
}

// ---------------------------------------------------------------------------------------------
// Client reports and share links
// ---------------------------------------------------------------------------------------------

const REPORT_SUMMARY_COLUMNS = 'id, project_id, title, created_by, created_at';
/** Every column a client may read: `token_hash` is withheld by a column grant. */
const LINK_COLUMNS = 'id, workspace_id, report_id, expires_at, revoked_at, revoked_by, created_by, created_at, last_viewed_at, view_count';

/** Newest first, without their snapshots. */
export async function listReports(client: StudioPulseClient, projectId: string): Promise<ReportSummary[]> {
  const rows = await listAll<ReportSummary>((from, to) =>
    client.from('project_reports').select(REPORT_SUMMARY_COLUMNS).eq('project_id', projectId).order('created_at').order('id').range(from, to),
  );
  return rows.reverse();
}

/** The approved snapshot of one report (immutable once published). */
export async function getReportSnapshot(client: StudioPulseClient, reportId: string): Promise<Json> {
  const row = must<{ snapshot: Json }>(await client.from('project_reports').select('snapshot').eq('id', reportId).single());
  return row.snapshot;
}

/** What publishing would store, built by the database from the selected records. Project editors only. */
export async function previewReport(client: StudioPulseClient, projectId: string, options: Record<string, unknown>): Promise<Json> {
  const { data, error } = await client.rpc('preview_project_report', { p_project_id: projectId, p_options: options as Json });
  if (error) fail(error);
  if (data === null) fail({ code: 'PGRST116' });
  return data;
}

/**
 * `previewReport` in the options' time zone, or once more in UTC when the database doesn't know
 * that zone (its zone data can be older than the browser's). Returns the options the preview was
 * built with: publishing must send exactly those.
 */
export async function previewReportInZone(
  client: StudioPulseClient,
  projectId: string,
  options: Record<string, unknown>,
): Promise<{ options: Record<string, unknown>; snapshot: Json }> {
  try {
    return { options, snapshot: await previewReport(client, projectId, options) };
  } catch (caught) {
    if (options.timeZone === 'UTC' || !isTimeZoneProblem(asProblem(caught))) throw caught;
    const utc = { ...options, timeZone: 'UTC' };
    return { options: utc, snapshot: await previewReport(client, projectId, utc) };
  }
}

/**
 * Store exactly the previewed snapshot. The database rebuilds it and refuses (40001) when the
 * project changed since the preview, so what is published is always what the approver saw.
 * `reportId` is chosen once per approved preview: sent again after a lost response, it returns
 * the report already stored instead of publishing a second one.
 */
export async function publishReport(
  client: StudioPulseClient,
  projectId: string,
  options: Record<string, unknown>,
  expected: Json,
  reportId: string,
): Promise<string> {
  return must(
    await client.rpc('publish_project_report', { p_project_id: projectId, p_options: options as Json, p_expected: expected, p_report_id: reportId }),
  );
}

export async function listReportLinks(client: StudioPulseClient, reportId: string): Promise<ReportLink[]> {
  const rows = await listAll<ReportLink>((from, to) =>
    client.from('project_report_links').select(LINK_COLUMNS).eq('report_id', reportId).order('created_at').order('id').range(from, to),
  );
  return rows.reverse();
}

/** A new share link. The token is returned here once; the database keeps only its hash. */
export async function createReportLink(
  client: StudioPulseClient,
  reportId: string,
  expiresAt: string,
): Promise<{ linkId: string; token: string; expiresAt: string }> {
  const rows = list(await client.rpc('create_project_report_link', { p_report_id: reportId, p_expires_at: expiresAt }));
  const row = rows[0];
  if (!row) fail({ code: 'PGRST116' });
  return { linkId: row.link_id, token: row.token, expiresAt: row.expires_at };
}

export async function revokeReportLink(client: StudioPulseClient, linkId: string): Promise<void> {
  const { error } = await client.rpc('revoke_project_report_link', { p_link_id: linkId });
  if (error) fail(error);
}

/**
 * The approved snapshot behind a share token, read with the anonymous key: `null` when the link
 * is unknown, expired or revoked (the database answers all three the same way).
 */
export async function readSharedReport(
  client: StudioPulseClient,
  token: string,
): Promise<{ report: Json; publishedAt: string; expiresAt: string } | null> {
  const { data, error } = await client.rpc('read_shared_project_report', { p_token: token });
  if (error) fail(error);
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  const record = data as Record<string, Json | undefined>;
  const publishedAt = record.publishedAt;
  const expiresAt = record.expiresAt;
  if (typeof publishedAt !== 'string' || typeof expiresAt !== 'string' || record.report === undefined) return null;
  return { report: record.report, publishedAt, expiresAt };
}
