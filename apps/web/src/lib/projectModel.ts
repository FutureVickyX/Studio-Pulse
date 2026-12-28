/**
 * Pure rules for project operations (Phase 4A): milestones, deliverables, resource links, the
 * activity feed and client reports. No I/O; unit-tested in tests/unit/web/project-ops.test.ts.
 * The database enforces every rule that matters for safety; these mirror them to decide what the
 * UI offers and to explain refusals before a round trip.
 */

import { Constants } from '@studio-pulse/database';
import type { Enums, Tables } from '@studio-pulse/database';

import type { Problem } from './errors';
import { PROJECT_STATUS_LABEL } from './model';
import type { Project, ProjectStatus, Task, Tone } from './model';

export type Milestone = Tables<'project_milestones'>;
export type MilestoneTask = Tables<'project_milestone_tasks'>;
export type Deliverable = Tables<'project_deliverables'>;
export type DeliverableTask = Tables<'project_deliverable_tasks'>;
export type DeliverableItem = Tables<'project_deliverable_items'>;
export type Resource = Tables<'project_resources'>;
export type ProjectActivity = Tables<'project_activity'>;
/** A published report without its snapshot (lists); the snapshot is read when one is opened. */
export type ReportSummary = Pick<Tables<'project_reports'>, 'id' | 'project_id' | 'title' | 'created_by' | 'created_at'>;
/** Everything about a share link except its token hash, which clients cannot read. */
export type ReportLink = Omit<Tables<'project_report_links'>, 'token_hash'>;
export type MilestoneStatus = Enums<'milestone_status'>;
export type DeliverableStatus = Enums<'deliverable_status'>;
export type ResourceKind = Enums<'project_resource_kind'>;

// ---------------------------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------------------------

export const MILESTONE_STATUSES: readonly MilestoneStatus[] = Constants.public.Enums.milestone_status;
export const DELIVERABLE_STATUSES: readonly DeliverableStatus[] = Constants.public.Enums.deliverable_status;
export const RESOURCE_KINDS: readonly ResourceKind[] = Constants.public.Enums.project_resource_kind;

export const MILESTONE_STATUS_LABEL: Readonly<Record<MilestoneStatus, string>> = {
  planned: 'Planned',
  in_progress: 'In progress',
  completed: 'Completed',
};
export const MILESTONE_STATUS_TONE: Readonly<Record<MilestoneStatus, Tone>> = {
  planned: 'neutral',
  in_progress: 'accent',
  completed: 'success',
};
export const DELIVERABLE_STATUS_LABEL: Readonly<Record<DeliverableStatus, string>> = {
  planned: 'Planned',
  in_progress: 'In progress',
  internal_review: 'Internal review',
  ready_for_delivery: 'Ready for delivery',
  delivered: 'Delivered',
};
export const DELIVERABLE_STATUS_TONE: Readonly<Record<DeliverableStatus, Tone>> = {
  planned: 'subtle',
  in_progress: 'accent',
  internal_review: 'warning',
  ready_for_delivery: 'neutral',
  delivered: 'success',
};
export const RESOURCE_KIND_LABEL: Readonly<Record<ResourceKind, string>> = {
  figma: 'Figma',
  framer: 'Framer',
  google_drive: 'Google Drive',
  github: 'GitHub',
  reference: 'Reference',
  other: 'Link',
};

// ---------------------------------------------------------------------------------------------
// Permissions the UI mirrors
// ---------------------------------------------------------------------------------------------

/** A deliverable's responsible member edits it and its checklist, but cannot reassign, move or archive it. */
export function canWorkOnDeliverable(deliverable: Pick<Deliverable, 'owner_id'>, projectEditor: boolean, userId: string): boolean {
  return projectEditor || deliverable.owner_id === userId;
}

/** Any member adds a resource link; its creator or a project editor changes or removes it. */
export function canEditResource(resource: Pick<Resource, 'created_by'>, projectEditor: boolean, userId: string): boolean {
  return projectEditor || resource.created_by === userId;
}

// ---------------------------------------------------------------------------------------------
// Links (resources and delivery links)
// ---------------------------------------------------------------------------------------------

export const URL_MAX = 2048;

/**
 * The database's rule (project_resources.url, project_deliverables.delivery_url), a little
 * stricter: http(s) only; a host without credentials (`@`), backslashes, spaces or control
 * characters; then an optional path, query or fragment without spaces or control characters.
 */
const SAFE_URL = /^https?:\/\/[^\s\u0000-\u001f\u007f-\u009f/?#@\\]+(?:[/?#][^\s\u0000-\u001f\u007f-\u009f]*)?$/i;

export type UrlCheck = { readonly ok: true; readonly url: string } | { readonly ok: false; readonly message: string };

/**
 * A link as typed, made safe to store and open: trimmed, `https://` added when no scheme was typed.
 * Anything with another scheme (`javascript:`, `data:`, `file:`…) is refused, never rewritten.
 */
export function normalizeUrl(input: string): UrlCheck {
  const trimmed = input.trim();
  if (trimmed === '') return { ok: false, message: 'Enter a link.' };
  const url = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (!/^https?:/i.test(url)) return { ok: false, message: 'Only web links (http or https) can be added.' };
  if (url.length > URL_MAX) return { ok: false, message: 'This link is longer than 2,048 characters.' };
  if (!SAFE_URL.test(url)) {
    return { ok: false, message: 'Enter a web address such as https://example.com, without spaces, a user name or a password.' };
  }
  return { ok: true, url };
}

/** The host name to show beside a link (the only "preview": nothing is fetched from it). */
export function urlHost(url: string): string | null {
  try {
    const host = new URL(url).hostname;
    return host === '' ? null : host.replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** The kind a link most likely is, from its host. */
export function detectResourceKind(url: string): ResourceKind {
  const host = urlHost(url)?.toLowerCase() ?? '';
  const on = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (on('figma.com')) return 'figma';
  if (on('framer.com') || on('framer.website') || on('framer.app') || on('framer.ai') || on('framercanvas.com')) return 'framer';
  if (on('drive.google.com') || on('docs.google.com')) return 'google_drive';
  if (on('github.com')) return 'github';
  return 'other';
}

// ---------------------------------------------------------------------------------------------
// Ordering, progress and deadlines (always counted from real rows; nothing is stored)
// ---------------------------------------------------------------------------------------------

/** The planned order: position, then creation. */
export function compareMilestones(a: Milestone, b: Milestone): number {
  if (a.position !== b.position) return a.position - b.position;
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Open ones first, earliest due date first (undated last), then by title. */
export function compareDeliverables(a: Deliverable, b: Deliverable): number {
  const doneA = a.status === 'delivered' ? 1 : 0;
  const doneB = b.status === 'delivered' ? 1 : 0;
  if (doneA !== doneB) return doneA - doneB;
  if (a.due_date !== b.due_date) {
    if (a.due_date === null) return 1;
    if (b.due_date === null) return -1;
    return a.due_date < b.due_date ? -1 : 1;
  }
  const byTitle = a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
  return byTitle !== 0 ? byTitle : a.id < b.id ? -1 : 1;
}

export function compareItems(a: DeliverableItem, b: DeliverableItem): number {
  if (a.position !== b.position) return a.position - b.position;
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return a.id < b.id ? -1 : 1;
}

export interface Progress {
  readonly done: number;
  readonly total: number;
}

/**
 * A milestone's progress: its linked tasks (archived ones left out) and its active deliverables.
 * A task counts when done, a deliverable when delivered. A milestone never completes itself.
 */
export function milestoneProgress(
  milestoneId: string,
  links: readonly Pick<MilestoneTask, 'milestone_id' | 'task_id'>[],
  tasks: readonly Pick<Task, 'id' | 'status'>[],
  deliverables: readonly Pick<Deliverable, 'milestone_id' | 'status' | 'archived_at'>[],
): Progress {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  let done = 0;
  let total = 0;
  for (const link of links) {
    if (link.milestone_id !== milestoneId) continue;
    const task = byId.get(link.task_id);
    if (!task || task.status === 'archived') continue;
    total += 1;
    if (task.status === 'done') done += 1;
  }
  for (const d of deliverables) {
    if (d.milestone_id !== milestoneId || d.archived_at !== null) continue;
    total += 1;
    if (d.status === 'delivered') done += 1;
  }
  return { done, total };
}

export function checklistProgress(items: readonly Pick<DeliverableItem, 'done'>[]): Progress {
  return { done: items.filter((i) => i.done).length, total: items.length };
}

/** The first active milestone in the planned order that is not completed. */
export function currentMilestone(milestones: readonly Milestone[]): Milestone | null {
  return [...milestones].filter((m) => m.archived_at === null && m.status !== 'completed').sort(compareMilestones)[0] ?? null;
}

export interface Deadline {
  readonly kind: 'milestone' | 'deliverable' | 'task' | 'project';
  readonly id: string;
  readonly title: string;
  readonly date: string;
}

/**
 * The next open date on or after `today` (milestone targets, deliverable and task due dates, the
 * project's due date), and how many open dates have already passed.
 */
export function deadlines(
  input: {
    project: Pick<Project, 'id' | 'name' | 'status' | 'due_date'>;
    milestones: readonly Milestone[];
    deliverables: readonly Deliverable[];
    tasks: readonly Pick<Task, 'id' | 'title' | 'status' | 'due_date' | 'project_id'>[];
  },
  today: string,
): { next: Deadline | null; overdue: number } {
  const open: Deadline[] = [];
  for (const m of input.milestones) {
    if (m.archived_at === null && m.status !== 'completed' && m.target_date) open.push({ kind: 'milestone', id: m.id, title: m.title, date: m.target_date });
  }
  for (const d of input.deliverables) {
    if (d.archived_at === null && d.status !== 'delivered' && d.due_date) open.push({ kind: 'deliverable', id: d.id, title: d.title, date: d.due_date });
  }
  for (const t of input.tasks) {
    if (t.project_id === input.project.id && t.status !== 'done' && t.status !== 'archived' && t.due_date) {
      open.push({ kind: 'task', id: t.id, title: t.title, date: t.due_date });
    }
  }
  const { project } = input;
  if (project.due_date && project.status !== 'completed' && project.status !== 'archived') {
    open.push({ kind: 'project', id: project.id, title: project.name, date: project.due_date });
  }
  const upcoming = open.filter((d) => d.date >= today).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { next: upcoming[0] ?? null, overdue: open.filter((d) => d.date < today).length };
}

/** Who is responsible for what in a project: the lead, and owners of open milestones and deliverables. */
export function responsiblePeople(
  project: Pick<Project, 'lead_id'>,
  milestones: readonly Milestone[],
  deliverables: readonly Deliverable[],
): { userId: string; lead: boolean; milestones: number; deliverables: number }[] {
  const people = new Map<string, { userId: string; lead: boolean; milestones: number; deliverables: number }>();
  const entry = (userId: string) => {
    let person = people.get(userId);
    if (!person) {
      person = { userId, lead: false, milestones: 0, deliverables: 0 };
      people.set(userId, person);
    }
    return person;
  };
  if (project.lead_id) entry(project.lead_id).lead = true;
  for (const m of milestones) if (m.owner_id && m.archived_at === null && m.status !== 'completed') entry(m.owner_id).milestones += 1;
  for (const d of deliverables) if (d.owner_id && d.archived_at === null && d.status !== 'delivered') entry(d.owner_id).deliverables += 1;
  return [...people.values()];
}

/**
 * Positions after moving one milestone up or down among the active ones (the reorder RPC takes
 * the whole list). Returns null when it cannot move that way.
 */
export function moveMilestone(active: readonly Milestone[], id: string, direction: -1 | 1): string[] | null {
  const ids = [...active].sort(compareMilestones).map((m) => m.id);
  const from = ids.indexOf(id);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  const [moved] = ids.splice(from, 1);
  if (moved === undefined) return null;
  ids.splice(to, 0, moved);
  return ids;
}

// ---------------------------------------------------------------------------------------------
// Activity feed
// ---------------------------------------------------------------------------------------------

function payloadOf(activity: Pick<ProjectActivity, 'payload'>): Record<string, unknown> {
  const p = activity.payload;
  return typeof p === 'object' && p !== null && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** The label of a known value; null for anything else (an own key only: not "constructor" or "toString"). */
function known<T extends string>(labels: Readonly<Record<T, string>>, value: unknown): string | null {
  return typeof value === 'string' && Object.hasOwn(labels, value) ? labels[value as T] : null;
}

function label<T extends string>(labels: Readonly<Record<T, string>>, value: unknown): string {
  return known(labels, value) ?? 'another status';
}

/**
 * What happened, as the rest of a sentence after the actor's name ("completed the task “Ship”").
 * `formatDate` turns a day key into words.
 */
export function describeActivity(activity: Pick<ProjectActivity, 'kind' | 'payload'>, formatDate: (day: string) => string = (d) => d): string {
  const p = payloadOf(activity);
  const title = `“${text(p.title) ?? 'Untitled'}”`;
  const to = text(p.to);
  const date = to ? formatDate(to) : null;
  switch (activity.kind) {
    case 'project_status_changed':
      return `changed the project from ${label<ProjectStatus>(PROJECT_STATUS_LABEL, p.from)} to ${label<ProjectStatus>(PROJECT_STATUS_LABEL, p.to)}`;
    case 'task_completed':
      return `completed the task ${title}`;
    case 'milestone_created':
      return `added the milestone ${title}`;
    case 'milestone_status_changed':
      return `moved the milestone ${title} to ${label(MILESTONE_STATUS_LABEL, p.to)}`;
    case 'milestone_rescheduled':
      return date ? `set the target date of ${title} to ${date}` : `removed the target date of ${title}`;
    case 'milestone_archived':
      return `archived the milestone ${title}`;
    case 'milestone_restored':
      return `restored the milestone ${title}`;
    case 'deliverable_created':
      return `added the deliverable ${title}`;
    case 'deliverable_status_changed':
      return `moved the deliverable ${title} to ${label(DELIVERABLE_STATUS_LABEL, p.to)}`;
    case 'deliverable_rescheduled':
      return date ? `set the due date of ${title} to ${date}` : `removed the due date of ${title}`;
    case 'deliverable_archived':
      return `archived the deliverable ${title}`;
    case 'deliverable_restored':
      return `restored the deliverable ${title}`;
    case 'resource_added': {
      // "the Figma link"; a plain or unknown kind is just "the link" (not "the Link link").
      const kind = p.kind === 'other' ? null : known(RESOURCE_KIND_LABEL, p.kind);
      return `added the ${kind ? `${kind} ` : ''}link ${title}`;
    }
    case 'resource_removed':
      return `removed the link ${title}`;
    case 'report_published':
      return `published the client report ${title}`;
    case 'report_link_created':
      return `created a share link for ${title}`;
    case 'report_link_revoked':
      return `revoked a share link for ${title}`;
  }
}

/** The history of one deliverable (its status changes and schedule), oldest first. */
export function deliverableHistory(activity: readonly ProjectActivity[], deliverableId: string): ProjectActivity[] {
  return activity
    .filter((a) => a.subject_id === deliverableId && a.kind.startsWith('deliverable_'))
    .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
}

// ---------------------------------------------------------------------------------------------
// Client reports
// ---------------------------------------------------------------------------------------------

export interface ReportMilestoneDone {
  readonly title: string;
  readonly description?: string;
  readonly targetDate?: string;
  readonly completedOn?: string;
}
export interface ReportMilestoneOpen {
  readonly title: string;
  readonly description?: string;
  readonly targetDate?: string;
  readonly status: MilestoneStatus;
}
export interface ReportDeliverableDone {
  readonly title: string;
  readonly description?: string;
  readonly milestone?: string;
  readonly deliveredOn?: string;
}
export interface ReportDeliverableOpen {
  readonly title: string;
  readonly description?: string;
  readonly milestone?: string;
  readonly status: DeliverableStatus;
  readonly dueDate?: string;
}

/** A client report snapshot, format 1 (built only by the database: `build_project_report`). */
export interface ReportSnapshot {
  readonly formatVersion: 1;
  readonly title: string;
  readonly project: { readonly name: string; readonly status: ProjectStatus; readonly startDate: string | null; readonly dueDate: string | null };
  readonly message: string | null;
  readonly milestones: { readonly completed: readonly ReportMilestoneDone[]; readonly upcoming: readonly ReportMilestoneOpen[] };
  readonly deliverables: { readonly completed: readonly ReportDeliverableDone[]; readonly pending: readonly ReportDeliverableOpen[] };
  readonly notes: readonly { readonly title: string; readonly body: string }[];
}

function obj(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
function day(value: unknown): string | undefined {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
}
function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function oneOf<T extends string>(values: readonly T[], value: unknown, fallback: T): T {
  return typeof value === 'string' && (values as readonly string[]).includes(value) ? (value as T) : fallback;
}
/** Only the keys that have a value (the snapshot leaves absent ones out). */
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/**
 * A snapshot read back from the database (or a share link), checked field by field. Anything
 * unexpected is dropped rather than shown; a value that is not a format-1 report is null.
 */
export function parseReportSnapshot(value: unknown): ReportSnapshot | null {
  const root = obj(value);
  if (!root || root.formatVersion !== 1) return null;
  const title = str(root.title);
  const project = obj(root.project);
  if (title === undefined || !project) return null;
  const milestones = obj(root.milestones) ?? {};
  const deliverables = obj(root.deliverables) ?? {};
  return {
    formatVersion: 1,
    title,
    project: {
      name: str(project.name) ?? '',
      status: oneOf(Constants.public.Enums.project_status, project.status, 'active'),
      startDate: day(project.startDate) ?? null,
      dueDate: day(project.dueDate) ?? null,
    },
    message: str(root.message) ?? null,
    milestones: {
      completed: arr(milestones.completed).flatMap((raw) => {
        const m = obj(raw);
        const t = str(m?.title);
        return m && t !== undefined
          ? [defined<ReportMilestoneDone>({ title: t, description: str(m.description), targetDate: day(m.targetDate), completedOn: day(m.completedOn) })]
          : [];
      }),
      upcoming: arr(milestones.upcoming).flatMap((raw) => {
        const m = obj(raw);
        const t = str(m?.title);
        return m && t !== undefined
          ? [
              defined<ReportMilestoneOpen>({
                title: t,
                description: str(m.description),
                targetDate: day(m.targetDate),
                status: oneOf(MILESTONE_STATUSES, m.status, 'planned'),
              }),
            ]
          : [];
      }),
    },
    deliverables: {
      completed: arr(deliverables.completed).flatMap((raw) => {
        const d = obj(raw);
        const t = str(d?.title);
        return d && t !== undefined
          ? [defined<ReportDeliverableDone>({ title: t, description: str(d.description), milestone: str(d.milestone), deliveredOn: day(d.deliveredOn) })]
          : [];
      }),
      pending: arr(deliverables.pending).flatMap((raw) => {
        const d = obj(raw);
        const t = str(d?.title);
        return d && t !== undefined
          ? [
              defined<ReportDeliverableOpen>({
                title: t,
                description: str(d.description),
                milestone: str(d.milestone),
                status: oneOf(DELIVERABLE_STATUSES, d.status, 'planned'),
                dueDate: day(d.dueDate),
              }),
            ]
          : [];
      }),
    },
    notes: arr(root.notes).flatMap((raw) => {
      const n = obj(raw);
      const t = str(n?.title);
      const b = str(n?.body);
      return t !== undefined && b !== undefined ? [{ title: t, body: b }] : [];
    }),
  };
}

export interface ReportDraft {
  readonly title: string;
  readonly message: string;
  readonly milestoneIds: readonly string[];
  readonly deliverableIds: readonly string[];
  readonly noteIds: readonly string[];
  readonly includeDescriptions: boolean;
}

export const REPORT_LIMITS = { title: 200, message: 4000, milestones: 200, deliverables: 200, notes: 10 } as const;

export function validateReportDraft(draft: ReportDraft): string | null {
  const title = draft.title.trim().length;
  if (title === 0) return 'Give the report a title.';
  if (title > REPORT_LIMITS.title) return `The title can be at most ${REPORT_LIMITS.title} characters.`;
  if (draft.message.trim().length > REPORT_LIMITS.message) return 'The message can be at most 4,000 characters.';
  if (draft.noteIds.length > REPORT_LIMITS.notes) return `Choose at most ${REPORT_LIMITS.notes} notes.`;
  if (draft.milestoneIds.length > REPORT_LIMITS.milestones || draft.deliverableIds.length > REPORT_LIMITS.deliverables) {
    return 'Choose at most 200 milestones and 200 deliverables.';
  }
  return null;
}

/** A zone the database accepts for the report's dates (`UTC` otherwise). */
export function reportTimeZone(zone: string): string {
  return /^(UTC|[A-Za-z]+(\/[A-Za-z0-9_+-]+)+)$/.test(zone) ? zone : 'UTC';
}

/**
 * The draft limited to what the composer lists now. A selected milestone or deliverable a teammate
 * archives, or a note that stops being shared, loses its checkbox: it must not be counted or sent
 * (the database would refuse the whole preview), and can't be cleared by hand any more.
 */
export function listedDraft(
  draft: ReportDraft,
  listed: { readonly milestoneIds: readonly string[]; readonly deliverableIds: readonly string[]; readonly noteIds: readonly string[] },
): ReportDraft {
  const within = (ids: readonly string[], allowed: readonly string[]) => {
    const set = new Set(allowed);
    return ids.filter((id) => set.has(id));
  };
  return {
    ...draft,
    milestoneIds: within(draft.milestoneIds, listed.milestoneIds),
    deliverableIds: within(draft.deliverableIds, listed.deliverableIds),
    noteIds: within(draft.noteIds, listed.noteIds),
  };
}

/**
 * What a failed publish means for the approved preview. A changed project (40001) or a selection
 * the database no longer accepts (22023: archived, unshared) withdraws it: it can never be
 * published, so preview again. A lost connection keeps it: the report may have been stored
 * (`maybeStored`), and publishing again sends the same report id, which returns that report
 * instead of a second one (as does an identical preview after it: `previewReportId`).
 */
export function publishFailure(problem: Problem): { readonly withdraw: boolean; readonly maybeStored: boolean; readonly problem: Problem } {
  switch (problem.kind) {
    case 'conflict':
      return {
        withdraw: true,
        maybeStored: false,
        problem: { ...problem, message: 'The project changed since this preview, so nothing was published. Preview it again to see the current version.' },
      };
    case 'invalid':
      return { withdraw: true, maybeStored: false, problem: { ...problem, message: `${problem.message} Nothing was published. Preview the report again.` } };
    case 'network':
      return {
        withdraw: false,
        maybeStored: true,
        problem: {
          ...problem,
          message: 'Couldn’t reach Studio Pulse, so the report may not have been published. It’s safe to publish again: if it was, you get that same report, not a copy.',
        },
      };
    default:
      return { withdraw: false, maybeStored: false, problem: { ...problem, message: `Couldn’t publish: ${problem.message}` } };
  }
}

/** A publish whose response was lost: the database may have stored its report under `reportId`. */
export interface UnconfirmedPublish {
  readonly reportId: string;
  readonly options: Record<string, unknown>;
  readonly snapshot: unknown;
}

/**
 * The report id of a new preview: a new one from `mint`, except after a publish whose response
 * was lost. A preview of the same options that comes back identical is that report again, so it
 * keeps its id: publishing it returns the report if it was stored, instead of storing a copy.
 */
export function previewReportId(
  unconfirmed: UnconfirmedPublish | null,
  options: Record<string, unknown>,
  snapshot: unknown,
  mint: () => string,
): string {
  return unconfirmed !== null && sameJson(unconfirmed.options, options) && sameJson(unconfirmed.snapshot, snapshot) ? unconfirmed.reportId : mint();
}

/** Equal JSON values, whatever the order of object keys (as the database compares `jsonb`). */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameJson(x, b[i]));
  }
  const left = obj(a);
  const right = obj(b);
  if (!left || !right) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((k) => Object.hasOwn(right, k) && sameJson(left[k], right[k]));
}

/**
 * The published report to show: the one picked, or the newest when none is. One picked but not
 * listed yet (just published: the list is reloading) is awaited, never replaced by another, so
 * a share link can't be created for the wrong report meanwhile. The newest, shown while none is
 * picked, comes back as `pin` for the tab to pick: a teammate publishing another report then
 * doesn't replace it (with the one-time address of a link just created, and where the next goes).
 */
export function pickReport<T extends { readonly id: string }>(
  rows: readonly T[],
  selectedId: string | null,
  listLoading: boolean,
): { readonly report: T | null; readonly waiting: boolean; readonly pin: string | null } {
  if (selectedId === null) {
    const newest = rows[0] ?? null;
    return { report: newest, waiting: false, pin: newest?.id ?? null };
  }
  const report = rows.find((r) => r.id === selectedId) ?? null;
  return { report, waiting: report === null && listLoading, pin: null };
}

/**
 * A preview that has come back. `askedAt` is the composer's edit count when it was requested and
 * `editsNow` the count now: one asked for before the latest edit shows a selection that is no
 * longer the draft, so it is dropped (the edit already withdrew the preview before it).
 */
export function arrivedPreview(
  askedAt: number,
  editsNow: number,
  snapshot: unknown,
): { readonly status: 'stale' } | { readonly status: 'unreadable' } | { readonly status: 'ready'; readonly report: ReportSnapshot } {
  if (askedAt !== editsNow) return { status: 'stale' };
  const report = parseReportSnapshot(snapshot);
  return report ? { status: 'ready', report } : { status: 'unreadable' };
}

/** The options `preview_project_report` and `publish_project_report` take. */
export function reportOptions(draft: ReportDraft, timeZone: string): Record<string, unknown> {
  return {
    title: draft.title.trim(),
    message: draft.message.trim(),
    milestoneIds: [...draft.milestoneIds],
    deliverableIds: [...draft.deliverableIds],
    noteIds: [...draft.noteIds],
    includeDescriptions: draft.includeDescriptions,
    timeZone: reportTimeZone(timeZone),
  };
}

/**
 * Plain text that Markdown shows as written, without changing the export's structure:
 * - Leading spaces and tabs are dropped from every line (the words stay, the indentation goes),
 *   so no line becomes indented code or a nested list item.
 * - Inline markers are escaped wherever they are: code, emphasis, strikethrough and `~~~` fences,
 *   links, HTML, tables.
 * - A line-leading heading, quote, list or setext (`===`, `---`) marker is escaped; a list number
 *   at its dot or parenthesis ("1\."): a backslash only escapes punctuation, so "\1." would show it.
 */
function mdText(value: string): string {
  return value
    .replace(/^[ \t]+/gm, '')
    .replace(/([\\`*_~[\]<>|])/g, '\\$1')
    .replace(/^([#>+=-])/gm, '\\$1')
    .replace(/^(\d+)([.)])/gm, '$1\\$2');
}

/** The report as Markdown, for the internal export. Note bodies are kept as written. */
export function reportToMarkdown(report: ReportSnapshot, formatDate: (day: string) => string = (d) => d): string {
  const lines: string[] = [`# ${mdText(report.title)}`, ''];
  const facts = [
    `**Project:** ${mdText(report.project.name)}`,
    `**Status:** ${PROJECT_STATUS_LABEL[report.project.status]}`,
    report.project.startDate ? `**Start:** ${formatDate(report.project.startDate)}` : null,
    report.project.dueDate ? `**Due:** ${formatDate(report.project.dueDate)}` : null,
  ].filter((line): line is string => line !== null);
  lines.push(facts.join('  \n'), '');
  if (report.message) lines.push(mdText(report.message), '');
  const section = (title: string, rows: string[]) => {
    if (rows.length === 0) return;
    lines.push(`## ${title}`, '', ...rows, '');
  };
  const described = (row: string, description?: string) => (description ? `${row}\n  ${mdText(description).replace(/\n/g, '\n  ')}` : row);
  section(
    'Completed milestones',
    report.milestones.completed.map((m) => described(`- ${mdText(m.title)}${m.completedOn ? ` (completed ${formatDate(m.completedOn)})` : ''}`, m.description)),
  );
  section(
    'Upcoming milestones',
    report.milestones.upcoming.map((m) =>
      described(`- ${mdText(m.title)}: ${MILESTONE_STATUS_LABEL[m.status]}${m.targetDate ? `, target ${formatDate(m.targetDate)}` : ''}`, m.description),
    ),
  );
  section(
    'Delivered',
    report.deliverables.completed.map((d) =>
      described(`- ${mdText(d.title)}${d.milestone ? ` (${mdText(d.milestone)})` : ''}${d.deliveredOn ? `, delivered ${formatDate(d.deliveredOn)}` : ''}`, d.description),
    ),
  );
  section(
    'In progress',
    report.deliverables.pending.map((d) =>
      described(
        `- ${mdText(d.title)}: ${DELIVERABLE_STATUS_LABEL[d.status]}${d.dueDate ? `, due ${formatDate(d.dueDate)}` : ''}${d.milestone ? ` (${mdText(d.milestone)})` : ''}`,
        d.description,
      ),
    ),
  );
  for (const note of report.notes) lines.push(`## ${mdText(note.title)}`, '', note.body, '');
  return `${lines.join('\n').trimEnd()}\n`;
}

/** A file name from the report's title: `december-update.md`. */
export function reportFileName(title: string, extension: 'md' | 'json'): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return `${slug || 'client-report'}.${extension}`;
}

// ---------------------------------------------------------------------------------------------
// Share links
// ---------------------------------------------------------------------------------------------

export type LinkState = 'active' | 'expired' | 'revoked';

export function linkState(link: Pick<ReportLink, 'expires_at' | 'revoked_at'>, now: number): LinkState {
  if (link.revoked_at !== null) return 'revoked';
  return Date.parse(link.expires_at) > now ? 'active' : 'expired';
}

export const LINK_EXPIRY_DAYS = [7, 30, 90] as const;
export type LinkExpiryDays = (typeof LINK_EXPIRY_DAYS)[number];

/**
 * When a new link expires: exactly the chosen days. The database tolerates a day of clock skew
 * and keeps a link to 90 days, so a browser clock a little ahead can't make "90 days" fail.
 */
export function linkExpiry(now: number, days: LinkExpiryDays): string {
  return new Date(now + days * 86_400_000).toISOString();
}

const TOKEN = /^[0-9a-f]{64}$/;
/** What a mail or chat client may stick to the end of a link: punctuation, quotes, brackets, spaces. */
const TRAILING = /[\s\p{P}\p{S}\p{Cf}]+$/u;

/** The page a share link opens: the token travels in the fragment, so it never reaches a server log. */
export function shareUrl(base: string, token: string): string {
  return `${base.replace(/#.*$/, '')}#/r/${token}`;
}

/** A share-link address; `token` is null when it is malformed. */
export interface ShareLink {
  readonly token: string | null;
}

/**
 * Every address under `#/r/` is a share link, so one cut short or mangled in a message opens the
 * share page ("isn't available") rather than the workspace sign-in. Trailing punctuation a mail or
 * chat client added (`…#/r/<token>).`) is ignored; what is left must be the 64 hex characters,
 * otherwise `token` is null and nothing is asked of the database. Null for every other address.
 */
export function parseShareLink(hash: string): ShareLink | null {
  const path = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!path.startsWith('/r/')) return null;
  let rest = path.slice(3);
  try {
    rest = decodeURIComponent(rest); // the browser percent-encodes a trailing quote or space
  } catch {
    // Not valid percent-encoding: then it is not a token either.
  }
  const candidate = rest.replace(TRAILING, '').toLowerCase();
  return { token: TOKEN.test(candidate) ? candidate : null };
}
