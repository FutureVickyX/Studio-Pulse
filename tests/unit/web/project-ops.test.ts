/**
 * Project operations (Phase 4A), web side: the pure rules of lib/projectModel.ts, the project
 * routes, realtime deletes, the cache lookup they rely on, the Markdown download type, and the
 * Supabase calls of lib/projectOps.ts against a recording fake client (no network, no database).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Json, ProjectActivityKind, StudioPulseClient } from '@studio-pulse/database';

import { PAGE_ROWS } from '../../../apps/web/src/lib/api';
import { DOWNLOAD_MIME_TYPE, downloadFile } from '../../../apps/web/src/lib/download';
import type { DownloadHost, DownloadLink } from '../../../apps/web/src/lib/download';
import { ProblemError } from '../../../apps/web/src/lib/errors';
import type { Project, Task } from '../../../apps/web/src/lib/model';
import {
  LINK_EXPIRY_DAYS,
  REPORT_LIMITS,
  URL_MAX,
  checklistProgress,
  compareDeliverables,
  compareMilestones,
  currentMilestone,
  deadlines,
  deliverableHistory,
  describeActivity,
  detectResourceKind,
  linkExpiry,
  linkState,
  milestoneProgress,
  moveMilestone,
  normalizeUrl,
  parseReportSnapshot,
  parseShareLink,
  reportFileName,
  reportOptions,
  reportTimeZone,
  reportToMarkdown,
  responsiblePeople,
  shareUrl,
  urlHost,
  validateReportDraft,
} from '../../../apps/web/src/lib/projectModel';
import type { Deliverable, Milestone, ProjectActivity, ReportDraft, ReportSnapshot } from '../../../apps/web/src/lib/projectModel';
import {
  createReportLink,
  deleteResource,
  listActivity,
  listReportLinks,
  listReports,
  previewReport,
  previewReportInZone,
  publishReport,
  readSharedReport,
  reorderMilestones,
  revokeReportLink,
  setLinkedTasks,
  updateMilestone,
} from '../../../apps/web/src/lib/projectOps';
import { WATCHED_TABLES, deletedRowId, watchWorkspace } from '../../../apps/web/src/lib/realtime';
import { PROJECT_TABS, PROJECT_TAB_LABEL, formatLocation, formatRoute, pageKey, parseLocation } from '../../../apps/web/src/lib/router';
import type { Route } from '../../../apps/web/src/lib/router';
import { clearQueries, holdsRow, seedQueryData } from '../../../apps/web/src/lib/store';

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

const T0 = '2026-11-01T09:00:00.000Z';
const PROJECT_ID = '0190a7f0-1111-7000-8000-00000000abcd';
const OTHER_PROJECT_ID = '0190a7f0-2222-7000-8000-00000000abcd';
const TASK_ID = '0190a7f0-3333-7000-8000-00000000abcd';
const TOKEN = '0123456789abcdef'.repeat(4);

function milestone(id: string, over: Partial<Milestone> = {}): Milestone {
  return {
    id,
    workspace_id: 'ws',
    project_id: 'p1',
    title: `Milestone ${id}`,
    description: '',
    internal_notes: '',
    status: 'planned',
    target_date: null,
    owner_id: null,
    position: 0,
    completed_at: null,
    archived_at: null,
    created_by: null,
    version: 1,
    created_at: T0,
    updated_at: T0,
    ...over,
  };
}

function deliverable(id: string, over: Partial<Deliverable> = {}): Deliverable {
  return {
    id,
    workspace_id: 'ws',
    project_id: 'p1',
    milestone_id: null,
    title: `Deliverable ${id}`,
    description: '',
    status: 'planned',
    owner_id: null,
    due_date: null,
    delivery_url: null,
    delivered_at: null,
    archived_at: null,
    created_by: null,
    version: 1,
    created_at: T0,
    updated_at: T0,
    ...over,
  };
}

function activity(id: string, kind: ProjectActivityKind, over: Partial<ProjectActivity> = {}): ProjectActivity {
  return { id, workspace_id: 'ws', project_id: 'p1', actor_id: null, kind, subject_id: null, payload: {}, created_at: T0, ...over };
}

type TaskRow = Pick<Task, 'id' | 'title' | 'status' | 'due_date' | 'project_id'>;
function task(id: string, over: Partial<TaskRow> = {}): TaskRow {
  return { id, title: `Task ${id}`, status: 'todo', due_date: null, project_id: 'p1', ...over };
}

/** A format-1 snapshot as `build_project_report` stores it (raw JSON, before parsing). */
function rawSnapshot(): Record<string, unknown> {
  return {
    formatVersion: 1,
    title: 'December update',
    project: { name: 'Website', status: 'active', startDate: '2026-10-01', dueDate: '2027-01-31' },
    message: 'Here is where we are.',
    milestones: {
      completed: [{ title: 'Kickoff', description: 'Agreed the scope.', targetDate: '2026-10-05', completedOn: '2026-10-06' }],
      upcoming: [{ title: 'Design', status: 'in_progress', targetDate: '2026-12-15' }],
    },
    deliverables: {
      completed: [{ title: 'Moodboard', milestone: 'Kickoff', deliveredOn: '2026-10-20' }],
      pending: [{ title: 'Homepage', status: 'internal_review', dueDate: '2026-12-12', milestone: 'Design' }],
    },
    notes: [{ title: 'Next steps', body: 'Review on **Friday**.\n- bring feedback' }],
  };
}

function snapshot(over: Partial<ReportSnapshot> = {}): ReportSnapshot {
  const parsed = parseReportSnapshot(rawSnapshot());
  if (!parsed) throw new Error('fixture snapshot must parse');
  return { ...parsed, ...over };
}

function draft(over: Partial<ReportDraft> = {}): ReportDraft {
  return { title: 'December update', message: '', milestoneIds: [], deliverableIds: [], noteIds: [], includeDescriptions: false, ...over };
}

// ---------------------------------------------------------------------------------------------
// A PostgREST-shaped fake client: records every chain and RPC; answers with queued replies in order
// ---------------------------------------------------------------------------------------------

type Call = { method: string; args: unknown[] };
type Reply = { data: unknown; error: unknown; count?: number | null };

function fakeClient(replies: Reply[] = []) {
  const chains: Call[][] = [];
  const rpcs: { name: string; args: unknown }[] = [];
  const next = (): Reply => replies.shift() ?? { data: null, error: null };
  const client = {
    from(table: string) {
      const chain: Call[] = [{ method: 'from', args: [table] }];
      chains.push(chain);
      const builder: object = new Proxy(
        {},
        {
          get(_target, method) {
            // Awaiting the chain takes the next reply (only when it is actually awaited).
            if (method === 'then') return (resolve: (value: Reply) => void) => resolve(next());
            return (...args: unknown[]) => {
              chain.push({ method: String(method), args });
              return builder;
            };
          },
        },
      );
      return builder;
    },
    rpc(name: string, args: unknown) {
      rpcs.push({ name, args });
      return Promise.resolve(next());
    },
  };
  return { client: client as unknown as StudioPulseClient, chains, rpcs };
}

async function problemOf(promise: Promise<unknown>): Promise<ProblemError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ProblemError);
  return error as ProblemError;
}

// ---------------------------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------------------------

describe('normalizeUrl: only safe web links are stored', () => {
  it('adds https:// when no scheme was typed, and trims', () => {
    expect(normalizeUrl('figma.com/file/abc')).toEqual({ ok: true, url: 'https://figma.com/file/abc' });
    expect(normalizeUrl('  www.example.com  ')).toEqual({ ok: true, url: 'https://www.example.com' });
  });

  it('accepts http and https with a path, query and fragment', () => {
    for (const url of [
      'https://example.com',
      'http://example.com',
      'https://example.com/path/to/file',
      'https://example.com/a?b=1&c=two',
      'https://example.com/a?b=1#section-2',
      'https://sub.example.co.uk:8443/x',
      'HTTPS://EXAMPLE.COM/Upper',
    ]) {
      expect(normalizeUrl(url)).toEqual({ ok: true, url });
    }
  });

  it('refuses other schemes, whatever their case or leading whitespace, without rewriting them', () => {
    for (const input of [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'JaVaScRiPt:alert(1)',
      '  javascript:alert(1)',
      '\n\tjavascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'vbscript:msgbox(1)',
      'ftp://example.com/file',
      'mailto:someone@example.com',
    ]) {
      const result = normalizeUrl(input);
      expect(result.ok, input).toBe(false);
      if (!result.ok) expect(result.message).toBe('Only web links (http or https) can be added.');
    }
  });

  it('refuses credentials, backslashes, spaces and control characters', () => {
    for (const input of [
      'https://user:pass@example.com',
      'https://user@example.com/',
      'example.com@evil.example',
      'https://example.com\\@evil.example',
      'https://evil.example\\example.com',
      'https:\\\\evil.example',
      'https://exa mple.com',
      'https://example.com/a b',
      'https://example.com/\u0000',
      'https://example.com/\u0007bell',
      'https://exa\u0001mple.com',
      'https://example.com/\u007f',
      'https://example.com/\u0085',
      '\u0001javascript:alert(1)',
      'https:///example.com',
      'http:example.com',
    ]) {
      expect(normalizeUrl(input).ok, JSON.stringify(input)).toBe(false);
    }
  });

  it('refuses an empty value and anything longer than 2,048 characters', () => {
    expect(normalizeUrl('   ')).toEqual({ ok: false, message: 'Enter a link.' });
    const base = 'https://example.com/';
    const longest = base + 'a'.repeat(URL_MAX - base.length);
    expect(longest).toHaveLength(2048);
    expect(normalizeUrl(longest)).toEqual({ ok: true, url: longest });
    expect(normalizeUrl(`${longest}a`)).toEqual({ ok: false, message: 'This link is longer than 2,048 characters.' });
    // The added scheme counts: 2,041 typed characters become 2,049.
    expect(normalizeUrl('e'.repeat(2041)).ok).toBe(false);
  });
});

describe('urlHost and detectResourceKind', () => {
  it('shows the host without www, and nothing for what is not a URL', () => {
    expect(urlHost('https://www.figma.com/file/abc')).toBe('figma.com');
    expect(urlHost('https://drive.google.com/drive/folders/x')).toBe('drive.google.com');
    expect(urlHost('not a url')).toBeNull();
    expect(urlHost('mailto:someone@example.com')).toBeNull();
  });

  it('recognises the hosts and their subdomains', () => {
    expect(detectResourceKind('https://www.figma.com/file/abc')).toBe('figma');
    expect(detectResourceKind('https://figma.com/proto/abc')).toBe('figma');
    expect(detectResourceKind('https://embed.figma.com/x')).toBe('figma');
    expect(detectResourceKind('https://framer.com/projects/x')).toBe('framer');
    expect(detectResourceKind('https://studio.framer.website')).toBe('framer');
    expect(detectResourceKind('https://site.framer.app')).toBe('framer');
    expect(detectResourceKind('https://drive.google.com/drive/folders/x')).toBe('google_drive');
    expect(detectResourceKind('https://docs.google.com/document/d/x')).toBe('google_drive');
    expect(detectResourceKind('https://github.com/org/repo')).toBe('github');
    expect(detectResourceKind('https://gist.github.com/x')).toBe('github');
    expect(detectResourceKind('HTTPS://GITHUB.COM/ORG')).toBe('github');
  });

  it('does not trust look-alike hosts', () => {
    for (const url of [
      'https://evilfigma.com/file',
      'https://figma.com.evil.example/file',
      'https://figma.com@evil.example/file',
      'https://notgithub.com/org',
      'https://github.com.evil.example',
      'https://raw.githubusercontent.com/x',
      'https://myframer.com',
      'https://google.com/drive',
      'https://mail.google.com',
      'https://evil.example/?u=https://figma.com',
      'https://figmа.com/file', // Cyrillic "а"
      'not a url',
    ]) {
      expect(detectResourceKind(url), url).toBe('other');
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Ordering, progress and deadlines
// ---------------------------------------------------------------------------------------------

describe('ordering', () => {
  it('milestones: position, then creation, then id', () => {
    const rows = [
      milestone('c', { position: 2 }),
      milestone('b2', { position: 1, created_at: '2026-11-02T00:00:00Z' }),
      milestone('b1', { position: 1, created_at: '2026-11-01T00:00:00Z' }),
      milestone('a2', { position: 0 }),
      milestone('a1', { position: 0 }),
    ];
    expect([...rows].sort(compareMilestones).map((m) => m.id)).toEqual(['a1', 'a2', 'b1', 'b2', 'c']);
    expect(compareMilestones(milestone('x'), milestone('x'))).toBe(0);
  });

  it('deliverables: open first, earliest due date first, undated last, then by title (case-insensitive)', () => {
    const rows = [
      deliverable('done', { status: 'delivered', due_date: '2026-01-01', title: 'A' }),
      deliverable('undated', { title: 'Aardvark' }),
      deliverable('late', { due_date: '2026-12-20', title: 'B' }),
      deliverable('soon-b', { due_date: '2026-12-10', title: 'banner' }),
      deliverable('soon-a', { due_date: '2026-12-10', title: 'Artwork' }),
    ];
    expect([...rows].sort(compareDeliverables).map((d) => d.id)).toEqual(['soon-a', 'soon-b', 'late', 'undated', 'done']);
  });
});

describe('milestoneProgress and checklistProgress', () => {
  const tasks: Pick<Task, 'id' | 'status'>[] = [
    { id: 't-done', status: 'done' },
    { id: 't-open', status: 'in_progress' },
    { id: 't-archived', status: 'archived' },
    { id: 't-other', status: 'done' },
  ];
  const links = [
    { milestone_id: 'm1', task_id: 't-done' },
    { milestone_id: 'm1', task_id: 't-open' },
    { milestone_id: 'm1', task_id: 't-archived' },
    { milestone_id: 'm1', task_id: 't-missing' },
    { milestone_id: 'm2', task_id: 't-other' },
  ];
  const deliverables = [
    deliverable('d-delivered', { milestone_id: 'm1', status: 'delivered' }),
    deliverable('d-open', { milestone_id: 'm1', status: 'internal_review' }),
    deliverable('d-archived', { milestone_id: 'm1', status: 'delivered', archived_at: T0 }),
    deliverable('d-other', { milestone_id: 'm2', status: 'delivered' }),
    deliverable('d-none', { milestone_id: null, status: 'delivered' }),
  ];

  it('counts linked tasks and active deliverables of this milestone only', () => {
    // Tasks: done + open (archived and unknown left out). Deliverables: delivered + open (archived left out).
    expect(milestoneProgress('m1', links, tasks, deliverables)).toEqual({ done: 2, total: 4 });
    expect(milestoneProgress('m2', links, tasks, deliverables)).toEqual({ done: 2, total: 2 });
    expect(milestoneProgress('m3', links, tasks, deliverables)).toEqual({ done: 0, total: 0 });
  });

  it('counts checklist items', () => {
    expect(checklistProgress([{ done: true }, { done: false }, { done: true }])).toEqual({ done: 2, total: 3 });
    expect(checklistProgress([])).toEqual({ done: 0, total: 0 });
  });
});

describe('currentMilestone', () => {
  it('is the first active, unfinished milestone in the planned order', () => {
    const rows = [
      milestone('late', { position: 3 }),
      milestone('archived', { position: 0, archived_at: T0 }),
      milestone('completed', { position: 1, status: 'completed' }),
      milestone('next', { position: 2, status: 'in_progress' }),
    ];
    expect(currentMilestone(rows)?.id).toBe('next');
    expect(currentMilestone([milestone('done', { status: 'completed' })])).toBeNull();
    expect(currentMilestone([])).toBeNull();
  });
});

describe('deadlines', () => {
  const today = '2026-12-04';
  const project: Pick<Project, 'id' | 'name' | 'status' | 'due_date'> = { id: 'p1', name: 'Website', status: 'active', due_date: '2026-12-31' };
  const milestones = [
    milestone('m-open', { target_date: '2026-12-10' }),
    milestone('m-completed', { target_date: '2026-12-01', status: 'completed' }),
    milestone('m-archived', { target_date: '2026-11-20', archived_at: T0 }),
    milestone('m-overdue', { target_date: '2026-11-30', status: 'in_progress' }),
    milestone('m-undated'),
  ];
  const deliverables = [
    deliverable('d-today', { due_date: today, status: 'in_progress', title: 'Homepage' }),
    deliverable('d-delivered', { due_date: '2026-11-01', status: 'delivered' }),
    deliverable('d-archived', { due_date: '2026-11-02', archived_at: T0 }),
  ];
  const tasks = [
    task('t-overdue', { due_date: '2026-12-02' }),
    task('t-done', { due_date: '2026-12-01', status: 'done' }),
    task('t-archived', { due_date: '2026-11-01', status: 'archived' }),
    task('t-elsewhere', { due_date: '2026-11-03', project_id: 'p2' }),
  ];

  it('the next open date is on or after today; earlier open dates are overdue', () => {
    expect(deadlines({ project, milestones, deliverables, tasks }, today)).toEqual({
      next: { kind: 'deliverable', id: 'd-today', title: 'Homepage', date: today },
      overdue: 2, // m-overdue and t-overdue
    });
    expect(deadlines({ project, milestones, deliverables, tasks }, '2026-12-05').next).toEqual({
      kind: 'milestone',
      id: 'm-open',
      title: 'Milestone m-open',
      date: '2026-12-10',
    });
  });

  it('counts the project due date only while the project is not completed or archived', () => {
    const empty = { milestones: [], deliverables: [], tasks: [] };
    expect(deadlines({ ...empty, project }, today).next).toEqual({ kind: 'project', id: 'p1', title: 'Website', date: '2026-12-31' });
    const pastDue = { ...project, due_date: '2026-11-01' };
    expect(deadlines({ ...empty, project: pastDue }, today)).toEqual({ next: null, overdue: 1 });
    expect(deadlines({ ...empty, project: { ...pastDue, status: 'completed' } }, today)).toEqual({ next: null, overdue: 0 });
    expect(deadlines({ ...empty, project: { ...pastDue, status: 'archived' } }, today)).toEqual({ next: null, overdue: 0 });
    expect(deadlines({ ...empty, project: { ...project, status: 'completed' } }, today).next).toBeNull();
  });
});

describe('responsiblePeople', () => {
  it('lists the lead and the owners of open milestones and deliverables', () => {
    const people = responsiblePeople(
      { lead_id: 'u-lead' },
      [
        milestone('m1', { owner_id: 'u-a' }),
        milestone('m2', { owner_id: 'u-a' }),
        milestone('m3', { owner_id: 'u-done', status: 'completed' }),
        milestone('m4', { owner_id: 'u-archived', archived_at: T0 }),
      ],
      [
        deliverable('d1', { owner_id: 'u-lead' }),
        deliverable('d2', { owner_id: 'u-delivered', status: 'delivered' }),
        deliverable('d3', { owner_id: 'u-b', status: 'ready_for_delivery' }),
        deliverable('d4', { owner_id: null }),
      ],
    );
    expect([...people].sort((a, b) => a.userId.localeCompare(b.userId))).toEqual([
      { userId: 'u-a', lead: false, milestones: 2, deliverables: 0 },
      { userId: 'u-b', lead: false, milestones: 0, deliverables: 1 },
      { userId: 'u-lead', lead: true, milestones: 0, deliverables: 1 },
    ]);
    expect(responsiblePeople({ lead_id: null }, [], [])).toEqual([]);
  });
});

describe('moveMilestone', () => {
  const rows = [milestone('c', { position: 2 }), milestone('a', { position: 0 }), milestone('b', { position: 1 })];

  it('returns every active id in the new order', () => {
    expect(moveMilestone(rows, 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(moveMilestone(rows, 'b', 1)).toEqual(['a', 'c', 'b']);
    expect(moveMilestone(rows, 'a', 1)).toEqual(['b', 'a', 'c']);
  });

  it('returns null at the edges and for an unknown id', () => {
    expect(moveMilestone(rows, 'a', -1)).toBeNull();
    expect(moveMilestone(rows, 'c', 1)).toBeNull();
    expect(moveMilestone(rows, 'missing', 1)).toBeNull();
    expect(moveMilestone([], 'a', 1)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// Activity feed
// ---------------------------------------------------------------------------------------------

describe('describeActivity', () => {
  const fmt = (d: string) => `day ${d}`;
  // A Record over the kind union: leaving out a kind (or a new one in the database types) fails the type check.
  const cases: Record<ProjectActivityKind, { payload: Json; text: string }> = {
    project_status_changed: { payload: { from: 'planning', to: 'on_hold' }, text: 'changed the project from Planning to On hold' },
    task_completed: { payload: { title: 'Ship' }, text: 'completed the task “Ship”' },
    milestone_created: { payload: { title: 'Alpha' }, text: 'added the milestone “Alpha”' },
    milestone_status_changed: { payload: { title: 'Alpha', from: 'planned', to: 'in_progress' }, text: 'moved the milestone “Alpha” to In progress' },
    milestone_rescheduled: { payload: { title: 'Alpha', to: '2026-12-10' }, text: 'set the target date of “Alpha” to day 2026-12-10' },
    milestone_archived: { payload: { title: 'Alpha' }, text: 'archived the milestone “Alpha”' },
    milestone_restored: { payload: { title: 'Alpha' }, text: 'restored the milestone “Alpha”' },
    deliverable_created: { payload: { title: 'Logo' }, text: 'added the deliverable “Logo”' },
    deliverable_status_changed: { payload: { title: 'Logo', to: 'ready_for_delivery' }, text: 'moved the deliverable “Logo” to Ready for delivery' },
    deliverable_rescheduled: { payload: { title: 'Logo', to: '2026-12-20' }, text: 'set the due date of “Logo” to day 2026-12-20' },
    deliverable_archived: { payload: { title: 'Logo' }, text: 'archived the deliverable “Logo”' },
    deliverable_restored: { payload: { title: 'Logo' }, text: 'restored the deliverable “Logo”' },
    resource_added: { payload: { title: 'Board', kind: 'figma' }, text: 'added the Figma link “Board”' },
    resource_removed: { payload: { title: 'Board', kind: 'figma' }, text: 'removed the link “Board”' },
    report_published: { payload: { title: 'December' }, text: 'published the client report “December”' },
    report_link_created: { payload: { title: 'December', expiresAt: '2027-01-01T00:00:00Z' }, text: 'created a share link for “December”' },
    report_link_revoked: { payload: { title: 'December' }, text: 'revoked a share link for “December”' },
  };

  it('describes all 17 kinds', () => {
    expect(Object.keys(cases)).toHaveLength(17);
    for (const [kind, { payload, text }] of Object.entries(cases) as [ProjectActivityKind, { payload: Json; text: string }][]) {
      expect(describeActivity({ kind, payload }, fmt), kind).toBe(text);
    }
  });

  it('says when a date was removed, and names an untitled subject', () => {
    expect(describeActivity({ kind: 'milestone_rescheduled', payload: { title: 'Alpha', to: null } })).toBe('removed the target date of “Alpha”');
    expect(describeActivity({ kind: 'deliverable_rescheduled', payload: { title: 'Logo' } })).toBe('removed the due date of “Logo”');
    expect(describeActivity({ kind: 'task_completed', payload: { title: '' } })).toBe('completed the task “Untitled”');
    expect(describeActivity({ kind: 'task_completed', payload: null })).toBe('completed the task “Untitled”');
    expect(describeActivity({ kind: 'task_completed', payload: ['not', 'an', 'object'] })).toBe('completed the task “Untitled”');
    expect(describeActivity({ kind: 'task_completed', payload: { title: 42 } })).toBe('completed the task “Untitled”');
  });

  it('writes "another status" for status values it does not know', () => {
    expect(describeActivity({ kind: 'project_status_changed', payload: { from: 'deleted', to: 7 } })).toBe(
      'changed the project from another status to another status',
    );
    expect(describeActivity({ kind: 'milestone_status_changed', payload: { title: 'Alpha', to: 'shipped' } })).toBe(
      'moved the milestone “Alpha” to another status',
    );
    expect(describeActivity({ kind: 'deliverable_status_changed', payload: { title: 'Logo', to: null } })).toBe(
      'moved the deliverable “Logo” to another status',
    );
  });

  // Only a label's own keys count: "constructor" or "toString" must not print a function's source.
  it('treats Object.prototype names as unknown statuses too', () => {
    expect(describeActivity({ kind: 'milestone_status_changed', payload: { title: 'Alpha', to: 'constructor' } })).toBe(
      'moved the milestone “Alpha” to another status',
    );
    expect(describeActivity({ kind: 'project_status_changed', payload: { from: 'toString', to: 'active' } })).toBe(
      'changed the project from another status to Active',
    );
  });

  it('names a link of a plain or unknown kind just "the link"', () => {
    for (const kind of ['other', 'dropbox', 'constructor', '__proto__', 7, null, undefined]) {
      expect(describeActivity({ kind: 'resource_added', payload: { title: 'Board', kind } as Json }), String(kind)).toBe('added the link “Board”');
    }
    expect(describeActivity({ kind: 'resource_added', payload: { title: 'Repo', kind: 'github' } })).toBe('added the GitHub link “Repo”');
    expect(describeActivity({ kind: 'resource_added', payload: { title: 'Drive', kind: 'google_drive' } })).toBe('added the Google Drive link “Drive”');
  });
});

describe('deliverableHistory', () => {
  it('keeps the deliverable events of one deliverable, oldest first', () => {
    const events = [
      activity('e3', 'deliverable_status_changed', { subject_id: 'd1', created_at: '2026-11-03T00:00:00Z' }),
      activity('e1', 'deliverable_created', { subject_id: 'd1', created_at: '2026-11-01T00:00:00Z' }),
      activity('e2', 'deliverable_rescheduled', { subject_id: 'd1', created_at: '2026-11-02T00:00:00Z' }),
      activity('x1', 'deliverable_created', { subject_id: 'd2' }),
      activity('x2', 'milestone_created', { subject_id: 'd1' }),
      activity('x3', 'resource_added', { subject_id: 'd1' }),
    ];
    expect(deliverableHistory(events, 'd1').map((e) => e.id)).toEqual(['e1', 'e2', 'e3']);
    expect(deliverableHistory(events, 'none')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Client reports
// ---------------------------------------------------------------------------------------------

describe('parseReportSnapshot', () => {
  it('reads a format-1 snapshot', () => {
    expect(parseReportSnapshot(rawSnapshot())).toEqual({
      formatVersion: 1,
      title: 'December update',
      project: { name: 'Website', status: 'active', startDate: '2026-10-01', dueDate: '2027-01-31' },
      message: 'Here is where we are.',
      milestones: {
        completed: [{ title: 'Kickoff', description: 'Agreed the scope.', targetDate: '2026-10-05', completedOn: '2026-10-06' }],
        upcoming: [{ title: 'Design', status: 'in_progress', targetDate: '2026-12-15' }],
      },
      deliverables: {
        completed: [{ title: 'Moodboard', milestone: 'Kickoff', deliveredOn: '2026-10-20' }],
        pending: [{ title: 'Homepage', status: 'internal_review', dueDate: '2026-12-12', milestone: 'Design' }],
      },
      notes: [{ title: 'Next steps', body: 'Review on **Friday**.\n- bring feedback' }],
    });
  });

  it('rejects what is not a format-1 report', () => {
    for (const value of [null, undefined, 'report', 1, true, [], [rawSnapshot()]]) {
      expect(parseReportSnapshot(value), JSON.stringify(value)).toBeNull();
    }
    expect(parseReportSnapshot({ ...rawSnapshot(), formatVersion: 2 })).toBeNull();
    expect(parseReportSnapshot({ ...rawSnapshot(), formatVersion: '1' })).toBeNull();
    const { formatVersion: _v, ...noVersion } = rawSnapshot();
    expect(parseReportSnapshot(noVersion)).toBeNull();
    const { title: _t, ...noTitle } = rawSnapshot();
    expect(parseReportSnapshot(noTitle)).toBeNull();
    expect(parseReportSnapshot({ ...rawSnapshot(), title: 42 })).toBeNull();
    expect(parseReportSnapshot({ ...rawSnapshot(), project: null })).toBeNull();
    expect(parseReportSnapshot({ ...rawSnapshot(), project: ['Website'] })).toBeNull();
  });

  it('drops malformed items and values, and falls back on unknown statuses', () => {
    const parsed = parseReportSnapshot({
      ...rawSnapshot(),
      project: { name: 7, status: 'deleted', startDate: '01/10/2026', dueDate: 20270131 },
      message: { text: 'not a string' },
      milestones: {
        completed: [null, 'Kickoff', 3, [], { description: 'no title' }, { title: 5 }, { title: 'Kept', completedOn: 'yesterday' }],
        upcoming: [{ title: 'Design', status: 'shipped', targetDate: '2026-12-15T00:00:00Z' }],
      },
      deliverables: { completed: 'none', pending: [{ title: 'Homepage', status: 99, milestone: 12 }] },
      notes: [{ title: 'No body' }, { body: 'No title' }, { title: 'Kept', body: '' }, 'note'],
    });
    expect(parsed).toEqual({
      formatVersion: 1,
      title: 'December update',
      project: { name: '', status: 'active', startDate: null, dueDate: null },
      message: null,
      milestones: { completed: [{ title: 'Kept' }], upcoming: [{ title: 'Design', status: 'planned' }] },
      deliverables: { completed: [], pending: [{ title: 'Homepage', status: 'planned' }] },
      notes: [{ title: 'Kept', body: '' }],
    });
    // Missing groups read as empty.
    const bare = parseReportSnapshot({ formatVersion: 1, title: 'Bare', project: {} });
    expect(bare?.milestones).toEqual({ completed: [], upcoming: [] });
    expect(bare?.deliverables).toEqual({ completed: [], pending: [] });
    expect(bare?.notes).toEqual([]);
  });

  it('ignores unexpected keys, so they can never reach a rendered report', () => {
    const raw = rawSnapshot();
    const parsed = parseReportSnapshot({
      ...raw,
      internalNotes: 'SECRET-ROOT',
      email: 'SECRET-EMAIL',
      project: { ...(raw.project as object), internal_notes: 'SECRET-PROJECT', lead_id: 'SECRET-LEAD' },
      milestones: {
        completed: [{ title: 'Kickoff', internal_notes: 'SECRET-MILESTONE', owner_id: 'SECRET-OWNER' }],
        upcoming: [{ title: 'Design', status: 'planned', internalNotes: 'SECRET-UPCOMING' }],
      },
      deliverables: {
        completed: [{ title: 'Moodboard', delivery_url: 'SECRET-URL' }],
        pending: [{ title: 'Homepage', status: 'planned', checklist: ['SECRET-ITEM'] }],
        archived: [{ title: 'SECRET-ARCHIVED' }],
      },
      notes: [{ title: 'Next steps', body: 'Body', id: 'SECRET-NOTE-ID', owner: 'SECRET-NOTE-OWNER' }],
    });
    expect(parsed).not.toBeNull();
    expect(Object.keys(parsed ?? {}).sort()).toEqual(['deliverables', 'formatVersion', 'message', 'milestones', 'notes', 'project', 'title']);
    expect(Object.keys(parsed?.project ?? {}).sort()).toEqual(['dueDate', 'name', 'startDate', 'status']);
    expect(Object.keys(parsed?.deliverables ?? {}).sort()).toEqual(['completed', 'pending']);
    expect(JSON.stringify(parsed)).not.toContain('SECRET');
  });
});

describe('validateReportDraft', () => {
  it('accepts a draft within the limits', () => {
    expect(validateReportDraft(draft())).toBeNull();
    expect(validateReportDraft(draft({ title: 't'.repeat(REPORT_LIMITS.title), message: 'm'.repeat(REPORT_LIMITS.message) }))).toBeNull();
    expect(
      validateReportDraft(
        draft({
          noteIds: Array.from({ length: 10 }, (_, i) => `n${i}`),
          milestoneIds: Array.from({ length: 200 }, (_, i) => `m${i}`),
          deliverableIds: Array.from({ length: 200 }, (_, i) => `d${i}`),
        }),
      ),
    ).toBeNull();
  });

  it('explains each refusal', () => {
    expect(validateReportDraft(draft({ title: '   ' }))).toBe('Give the report a title.');
    expect(validateReportDraft(draft({ title: 't'.repeat(201) }))).toBe('The title can be at most 200 characters.');
    expect(validateReportDraft(draft({ message: 'm'.repeat(4001) }))).toBe('The message can be at most 4,000 characters.');
    expect(validateReportDraft(draft({ noteIds: Array.from({ length: 11 }, (_, i) => `n${i}`) }))).toBe('Choose at most 10 notes.');
    expect(validateReportDraft(draft({ milestoneIds: Array.from({ length: 201 }, (_, i) => `m${i}`) }))).toBe(
      'Choose at most 200 milestones and 200 deliverables.',
    );
    expect(validateReportDraft(draft({ deliverableIds: Array.from({ length: 201 }, (_, i) => `d${i}`) }))).toBe(
      'Choose at most 200 milestones and 200 deliverables.',
    );
  });
});

describe('reportTimeZone and reportOptions', () => {
  it('passes IANA zones through and turns anything else into UTC', () => {
    for (const zone of ['UTC', 'Europe/London', 'America/Argentina/Buenos_Aires', 'Etc/GMT+5', 'America/Port-au-Prince']) {
      expect(reportTimeZone(zone)).toBe(zone);
    }
    for (const zone of ['', 'utc', 'Europe', "Europe/London'; drop table x; --", '../etc/passwd', 'Europe/', '+05:00']) {
      expect(reportTimeZone(zone), zone).toBe('UTC');
    }
  });

  it('builds the RPC options: trimmed text, copied id lists, a safe zone', () => {
    const input = draft({ title: '  December  ', message: '  Hello \n', milestoneIds: ['m1'], deliverableIds: ['d1'], noteIds: ['n1'], includeDescriptions: true });
    const options = reportOptions(input, 'Not a zone');
    expect(options).toEqual({
      title: 'December',
      message: 'Hello',
      milestoneIds: ['m1'],
      deliverableIds: ['d1'],
      noteIds: ['n1'],
      includeDescriptions: true,
      timeZone: 'UTC',
    });
    expect(options.milestoneIds).not.toBe(input.milestoneIds);
    expect(reportOptions(input, 'Europe/Paris').timeZone).toBe('Europe/Paris');
  });
});

describe('reportToMarkdown', () => {
  it('writes the sections that have content, with the injected date format', () => {
    const md = reportToMarkdown(snapshot(), (d) => `D(${d})`);
    expect(md.startsWith('# December update\n\n**Project:** Website  \n**Status:** Active  \n**Start:** D(2026-10-01)  \n**Due:** D(2027-01-31)\n')).toBe(
      true,
    );
    expect(md).toContain('\nHere is where we are.\n');
    expect(md).toContain('## Completed milestones\n\n- Kickoff (completed D(2026-10-06))\n  Agreed the scope.\n');
    expect(md).toContain('## Upcoming milestones\n\n- Design: In progress, target D(2026-12-15)\n');
    expect(md).toContain('## Delivered\n\n- Moodboard (Kickoff), delivered D(2026-10-20)\n');
    expect(md).toContain('## In progress\n\n- Homepage: Internal review, due D(2026-12-12) (Design)\n');
    // Note bodies are kept as written.
    expect(md).toContain('## Next steps\n\nReview on **Friday**.\n- bring feedback\n');
    expect(md.endsWith('\n')).toBe(true);
    expect(md.endsWith('\n\n')).toBe(false);

    const empty = reportToMarkdown(
      snapshot({ message: null, milestones: { completed: [], upcoming: [] }, deliverables: { completed: [], pending: [] }, notes: [] }),
    );
    expect(empty).not.toContain('##');
  });

  it('escapes Markdown and HTML-significant characters in titles and text', () => {
    const md = reportToMarkdown(
      snapshot({
        title: '<script>alert(1)</script> *bold* _it_ `code` [x](javascript:alert(1)) |a|b| \\',
        project: { name: '<img src=x onerror=alert(1)>', status: 'active', startDate: null, dueDate: null },
        message: '# Not a heading\n> not a quote\n- not a list\n+ not a list',
        milestones: { completed: [{ title: '[Click](https://evil.example)' }], upcoming: [] },
        deliverables: { completed: [], pending: [] },
        notes: [],
      }),
    );
    // Every "<" is escaped ("\<"), so no tag survives a Markdown renderer.
    expect(md).not.toMatch(/(^|[^\\])</m);
    expect(md).not.toMatch(/(^|[^\\])\[x\]\(/);
    expect(md).not.toMatch(/(^|[^\\])\[Click\]\(/);
    expect(md).toContain(
      '# \\<script\\>alert(1)\\</script\\> \\*bold\\* \\_it\\_ \\`code\\` \\[x\\](javascript:alert(1)) \\|a\\|b\\| \\\\\n',
    );
    expect(md).toContain('**Project:** \\<img src=x onerror=alert(1)\\>');
    expect(md).toContain('\\# Not a heading\n\\> not a quote\n\\- not a list\n\\+ not a list');
    expect(md).toContain('- \\[Click\\](https://evil.example)');
  });

  // CommonMark only treats a backslash before punctuation as an escape: "\1." would show the "\".
  it('escapes a leading ordered-list number without a visible backslash', () => {
    const md = reportToMarkdown(snapshot({ message: '1. Kickoff is done\n12) Design next\nPhase 2. later' }));
    expect(md).toContain('\n1\\. Kickoff is done\n12\\) Design next\nPhase 2. later\n');
    expect(md).not.toMatch(/\\\d/);
  });

  it('escapes indented list markers (the indentation is dropped)', () => {
    const md = reportToMarkdown(snapshot({ message: 'Done:\n  - not a list\n   1. not a list\n\t+ not a list\n    * not a list\n 3) not a list' }));
    expect(md).toContain('\nDone:\n\\- not a list\n1\\. not a list\n\\+ not a list\n\\* not a list\n3\\) not a list\n');
  });

  it('escapes every "~", so a "~~~" line opens no code block and "~~" strikes nothing through', () => {
    const md = reportToMarkdown(snapshot({ message: '~~~\nthe rest of the export\n  ~~~js\n~~gone~~ and ~ alone' }));
    expect(md).toContain('\n\\~\\~\\~\nthe rest of the export\n\\~\\~\\~js\n\\~\\~gone\\~\\~ and \\~ alone\n');
    expect(md).not.toMatch(/(^|[^\\])~/m);
    // The sections after the message are still headings.
    expect(md).toContain('\n## Completed milestones\n');
  });

  it('escapes a line-leading "=" or "-", so no line underlines the one above as a heading', () => {
    const md = reportToMarkdown(snapshot({ message: 'Big news\n===\nSmaller news\n  ---\na = b' }));
    expect(md).toContain('\nBig news\n\\===\nSmaller news\n\\---\na = b\n');
  });

  it('drops the indentation that would make indented code, in the message and in descriptions', () => {
    const md = reportToMarkdown(
      snapshot({
        message: 'Intro\n\n    not code\n\t\talso not code',
        milestones: { completed: [{ title: 'Kickoff', description: 'Scope\n\n      not code either' }], upcoming: [] },
      }),
    );
    expect(md).toContain('\nIntro\n\nnot code\nalso not code\n');
    // A description's lines are indented once, under their list item: never four spaces or a tab.
    expect(md).toContain('- Kickoff\n  Scope\n  \n  not code either\n');
    expect(md).not.toMatch(/^( {4,}|\t)/m);
  });
});

describe('reportFileName', () => {
  it('slugs the title', () => {
    expect(reportFileName('December update!', 'md')).toBe('december-update.md');
    expect(reportFileName('Café — Résumé', 'json')).toBe('cafe-resume.json');
    expect(reportFileName('../../etc/passwd', 'md')).toBe('etc-passwd.md');
    expect(reportFileName('', 'md')).toBe('client-report.md');
    expect(reportFileName('!!!', 'json')).toBe('client-report.json');
    const long = reportFileName(`${'word '.repeat(30)}end`, 'md');
    expect(long.length).toBeLessThanOrEqual(63);
    expect(long).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*\.md$/);
  });
});

// ---------------------------------------------------------------------------------------------
// Share links
// ---------------------------------------------------------------------------------------------

describe('share links', () => {
  const now = Date.parse('2026-12-04T12:00:00.000Z');

  it('linkState: revoked wins over expiry; a link expires at its expiry instant', () => {
    const expires = '2026-12-10T12:00:00.000Z';
    expect(linkState({ expires_at: expires, revoked_at: null }, now)).toBe('active');
    expect(linkState({ expires_at: expires, revoked_at: '2026-12-01T00:00:00Z' }, now)).toBe('revoked');
    expect(linkState({ expires_at: '2026-12-01T00:00:00Z', revoked_at: '2026-11-30T00:00:00Z' }, now)).toBe('revoked');
    expect(linkState({ expires_at: '2026-12-01T00:00:00Z', revoked_at: null }, now)).toBe('expired');
    const at = Date.parse(expires);
    expect(linkState({ expires_at: expires, revoked_at: null }, at - 1)).toBe('active');
    expect(linkState({ expires_at: expires, revoked_at: null }, at)).toBe('expired');
  });

  // The database takes up to a day over 90 (a client clock running ahead) and clamps it to 90.
  it('linkExpiry: exactly the chosen days from now', () => {
    expect(LINK_EXPIRY_DAYS).toEqual([7, 30, 90]);
    for (const days of LINK_EXPIRY_DAYS) {
      const iso = linkExpiry(now, days);
      expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(Date.parse(iso) - now).toBe(days * 86_400_000);
    }
    expect(linkExpiry(now, 90)).toBe('2027-03-04T12:00:00.000Z');
  });

  it('shareUrl: the token goes in a fresh fragment', () => {
    expect(shareUrl('https://app.example.com/', TOKEN)).toBe(`https://app.example.com/#/r/${TOKEN}`);
    expect(shareUrl(`https://app.example.com/#/projects/${PROJECT_ID}/reports`, TOKEN)).toBe(`https://app.example.com/#/r/${TOKEN}`);
    expect(shareUrl('https://app.example.com/?a=1#x#y', TOKEN)).toBe(`https://app.example.com/?a=1#/r/${TOKEN}`);
    expect(parseShareLink(new URL(shareUrl('https://app.example.com/web/', TOKEN)).hash)).toEqual({ token: TOKEN });
  });

  it('parseShareLink: the 64 hex characters, ignoring what a mail or chat client added after them', () => {
    expect(parseShareLink(`#/r/${TOKEN}`)).toEqual({ token: TOKEN });
    expect(parseShareLink(`/r/${TOKEN}`)).toEqual({ token: TOKEN });
    expect(parseShareLink(`#/r/${TOKEN}/`)).toEqual({ token: TOKEN });
    expect(parseShareLink(`#/r/${TOKEN.toUpperCase()}`)).toEqual({ token: TOKEN });
    for (const tail of ['.', ')', '"', "'", ',', ';', ':', '!', '?', ']', '}', '>', ').', '".', '…', '”', '%22', '%20', '%29.', '%E2%80%9D', ' \n', '\u200b']) {
      expect(parseShareLink(`#/r/${TOKEN}${tail}`), JSON.stringify(tail)).toEqual({ token: TOKEN });
    }
  });

  it('parseShareLink: anything else under #/r/ is a share link without a token (no workspace sign-in, no request)', () => {
    for (const hash of [
      '#/r/',
      `#/r/${TOKEN.slice(1)}`, // 63
      `#/r/${TOKEN.slice(1)}.`, // 63, then punctuation
      `#/r/${TOKEN}0`, // 65
      `#/r/${TOKEN.slice(1)}g`,
      `#/r/${TOKEN.slice(2)}%20`,
      `#/r/${TOKEN}/extra`,
      `#/r/x/${TOKEN}`,
      `#/r/${TOKEN}?task=${TASK_ID}`,
      `#/r/${TOKEN}#again`,
      `#/r/${TOKEN}%E0%A4%A`, // not valid percent-encoding
      `/r/not-a-token`,
    ]) {
      expect(parseShareLink(hash), hash).toEqual({ token: null });
    }
  });

  it('parseShareLink: every other address is not a share link', () => {
    for (const hash of ['', '#', '#/', '#/r', `#/report/${TOKEN}`, '#/projects', `#/projects/${PROJECT_ID}`, `#//r/${TOKEN}`, ` #/r/${TOKEN}`, `#r/${TOKEN}`]) {
      expect(parseShareLink(hash), hash).toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Router: project tabs
// ---------------------------------------------------------------------------------------------

describe('project tab routes', () => {
  it('lists the tabs in order, each with a label', () => {
    expect(PROJECT_TABS).toEqual(['overview', 'tasks', 'milestones', 'resources', 'deliverables', 'time', 'activity', 'reports']);
    for (const tab of PROJECT_TABS) expect(PROJECT_TAB_LABEL[tab]).toBeTruthy();
  });

  it('round-trip every tab; the overview has no third segment', () => {
    for (const tab of PROJECT_TABS) {
      const route: Route = tab === 'overview' ? { name: 'project', id: PROJECT_ID } : { name: 'project', id: PROJECT_ID, tab };
      const hash = formatRoute(route);
      expect(hash).toBe(tab === 'overview' ? `#/projects/${PROJECT_ID}` : `#/projects/${PROJECT_ID}/${tab}`);
      expect(parseLocation(hash).route).toStrictEqual(route);
    }
    expect(parseLocation(`#/projects/${PROJECT_ID}/milestones`).route).toStrictEqual({ name: 'project', id: PROJECT_ID, tab: 'milestones' });
  });

  it('an "overview" segment or an unknown tab opens the overview', () => {
    const overview = { name: 'project', id: PROJECT_ID };
    expect(parseLocation(`#/projects/${PROJECT_ID}/overview`).route).toStrictEqual(overview);
    expect(parseLocation(`#/projects/${PROJECT_ID}/bogus`).route).toStrictEqual(overview);
    expect(parseLocation(`#/projects/${PROJECT_ID}/Milestones`).route).toStrictEqual(overview);
    expect(parseLocation(`#/projects/${PROJECT_ID}/constructor`).route).toStrictEqual(overview);
    expect(parseLocation(`#/projects/${PROJECT_ID.toUpperCase()}/reports`).route).toStrictEqual({ name: 'project', id: PROJECT_ID, tab: 'reports' });
  });

  it('carry an open task beside a tab', () => {
    expect(parseLocation(`#/projects/${PROJECT_ID}/deliverables?task=${TASK_ID}`)).toStrictEqual({
      route: { name: 'project', id: PROJECT_ID, tab: 'deliverables' },
      taskId: TASK_ID,
      notifications: false,
    });
    expect(formatLocation({ route: { name: 'project', id: PROJECT_ID, tab: 'activity' }, taskId: TASK_ID })).toBe(
      `#/projects/${PROJECT_ID}/activity?task=${TASK_ID}`,
    );
  });

  it('carry the notifications panel, alone or under a task', () => {
    const route = { name: 'project', id: PROJECT_ID, tab: 'activity' } as const;
    for (const taskId of [null, TASK_ID]) {
      const location = { route, taskId, notifications: true };
      const hash = formatLocation(location);
      expect(hash).toBe(`#/projects/${PROJECT_ID}/activity?panel=notifications${taskId ? `&task=${TASK_ID}` : ''}`);
      expect(parseLocation(hash)).toStrictEqual(location);
    }
    expect(parseLocation('#/tasks?panel=other').notifications).toBe(false);
  });

  it('the old notifications page address, which the desktop app opens, shows the panel over the overview', () => {
    expect(parseLocation('#/notifications')).toStrictEqual({ route: { name: 'overview' }, taskId: null, notifications: true });
  });

  it('a share-link address is not a workspace route', () => {
    expect(parseLocation(`#/r/${TOKEN}`).route).toEqual({ name: 'overview' });
  });

  it('pageKey: one page per project whatever the tab, another for another project', () => {
    const keys = PROJECT_TABS.map((tab) => pageKey(tab === 'overview' ? { name: 'project', id: PROJECT_ID } : { name: 'project', id: PROJECT_ID, tab }));
    expect(new Set(keys)).toEqual(new Set([`#/projects/${PROJECT_ID}`]));
    expect(pageKey({ name: 'project', id: OTHER_PROJECT_ID, tab: 'milestones' })).not.toBe(pageKey({ name: 'project', id: PROJECT_ID, tab: 'milestones' }));
    expect(pageKey({ name: 'tasks', view: 'all' })).toBe('#/tasks/all');
    expect(pageKey({ name: 'projects' })).toBe('#/projects');
  });
});

// ---------------------------------------------------------------------------------------------
// Realtime deletes and the cache lookup behind them
// ---------------------------------------------------------------------------------------------

describe('realtime', () => {
  afterEach(() => {
    clearQueries();
    vi.unstubAllGlobals();
  });

  it('deletedRowId: the row id, or the milestone or deliverable a task link belonged to', () => {
    expect(deletedRowId({ id: 'row' })).toBe('row');
    expect(deletedRowId({ milestone_id: 'm1', task_id: 't1' })).toBe('m1');
    expect(deletedRowId({ deliverable_id: 'd1', task_id: 't1' })).toBe('d1');
    expect(deletedRowId({ id: 'row', milestone_id: 'm1' })).toBe('row');
    expect(deletedRowId({ id: 5, milestone_id: 'm1' })).toBe('m1');
    expect(deletedRowId({})).toBeNull();
    expect(deletedRowId({ task_id: 't1' })).toBeNull();
    expect(deletedRowId({ id: 42 })).toBeNull();
    for (const value of [null, undefined, 'row', 7, true, []]) expect(deletedRowId(value)).toBeNull();
  });

  it('watches the project tables but never the share links (their rows carry token hashes)', () => {
    expect(WATCHED_TABLES).not.toContain('project_report_links');
    for (const table of [
      'project_milestones',
      'project_milestone_tasks',
      'project_deliverables',
      'project_deliverable_tasks',
      'project_deliverable_items',
      'project_resources',
      'project_activity',
      'project_reports',
    ] as const) {
      expect(WATCHED_TABLES).toContain(table);
    }
    expect(new Set(WATCHED_TABLES).size).toBe(WATCHED_TABLES.length);
  });

  it('a deleted task link refreshes only when its milestone is in this workspace’s cached plan', () => {
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    type Handler = { type: string; filter: { event: string; table: string; filter?: string }; callback: (payload: { old: unknown }) => void };
    const handlers: Handler[] = [];
    const channel = {
      on(type: string, filter: Handler['filter'], callback: Handler['callback']) {
        handlers.push({ type, filter, callback });
        return channel;
      },
      subscribe: () => channel,
    };
    const client = { channel: () => channel, removeChannel: vi.fn(async () => 'ok') } as unknown as StudioPulseClient;
    seedQueryData('ws:ws1:ops:milestones:p1', { milestones: [{ id: 'm1' }], taskLinks: [{ milestone_id: 'm1', task_id: 't1' }] });
    seedQueryData('ws:ws2:ops:milestones:p9', { milestones: [{ id: 'm9' }], taskLinks: [] });

    const onChange = vi.fn();
    const stop = watchWorkspace(client, 'ws1', onChange);
    expect(handlers.some((h) => h.filter.table === 'project_report_links')).toBe(false);
    for (const h of handlers.filter((h) => h.filter.event !== 'DELETE')) expect(h.filter.filter).toBe('workspace_id=eq.ws1');

    const onDelete = handlers.find((h) => h.filter.event === 'DELETE' && h.filter.table === 'project_milestone_tasks');
    onDelete?.callback({ old: { milestone_id: 'm1', task_id: 't1' } });
    expect(onChange).toHaveBeenCalledWith('project_milestone_tasks');
    onChange.mockClear();
    onDelete?.callback({ old: { milestone_id: 'm9', task_id: 't9' } }); // another workspace's milestone
    onDelete?.callback({ old: { task_id: 't1' } });
    onDelete?.callback({ old: null });
    expect(onChange).not.toHaveBeenCalled();
    stop();
  });

  it('holdsRow looks into the lists of a cached object (a project plan), one level deep', () => {
    seedQueryData('ws:a:ops:milestones:p1', { milestones: [{ id: 'm1' }, { id: 'm2' }], taskLinks: [{ milestone_id: 'm1', task_id: 't1' }] });
    seedQueryData('ws:a:ops:deliverables:p1', { deliverables: [{ id: 'd1' }], taskLinks: [], items: [{ id: 'i1', deliverable_id: 'd1' }] });
    seedQueryData('ws:b:ops:milestones:p2', { milestones: [{ id: 'm-b' }], taskLinks: [] });
    expect(holdsRow('ws:a:', 'm2')).toBe(true);
    expect(holdsRow('ws:a:', 'd1')).toBe(true);
    expect(holdsRow('ws:a:', 'i1')).toBe(true);
    // Only rows' own ids count, and only under the prefix.
    expect(holdsRow('ws:a:', 't1')).toBe(false);
    expect(holdsRow('ws:a:', 'm-b')).toBe(false);
    expect(holdsRow('ws:b:', 'm-b')).toBe(true);
  });
});

describe('download formats', () => {
  it('Markdown is saved as UTF-8 text/markdown', () => {
    expect(DOWNLOAD_MIME_TYPE.markdown).toBe('text/markdown;charset=utf-8');
    const blobs: Blob[] = [];
    const link: DownloadLink = { href: '', download: '', rel: '', style: { display: '' }, click: () => undefined, remove: () => undefined };
    const host: DownloadHost = {
      createLink: () => link,
      attach: () => undefined,
      createObjectURL: (blob) => {
        blobs.push(blob);
        return 'blob:report';
      },
      revokeObjectURL: () => undefined,
      later: (taskToRun) => taskToRun(),
    };
    downloadFile({ fileName: 'december-update.md', content: '# December', format: 'markdown' }, host);
    expect(blobs[0]?.type).toBe('text/markdown;charset=utf-8');
    expect(link.download).toBe('december-update.md');
  });
});

// ---------------------------------------------------------------------------------------------
// lib/projectOps.ts against a fake client
// ---------------------------------------------------------------------------------------------

describe('projectOps: reports and share links', () => {
  it('listReportLinks reads explicit columns, never token_hash, newest first', async () => {
    const rows = [
      { id: 'l1', created_at: '2026-12-01T00:00:00Z' },
      { id: 'l2', created_at: '2026-12-02T00:00:00Z' },
    ];
    const { client, chains, rpcs } = fakeClient([{ data: rows, error: null }]);
    const links = await listReportLinks(client, 'r1');
    expect(links.map((l) => l.id)).toEqual(['l2', 'l1']);
    expect(rpcs).toEqual([]);
    expect(chains).toHaveLength(1);
    const chain = chains[0] ?? [];
    expect(chain[0]).toEqual({ method: 'from', args: ['project_report_links'] });
    const selects = chain.filter((c) => c.method === 'select');
    expect(selects).toHaveLength(1);
    const columns = String(selects[0]?.args[0]).split(',').map((c) => c.trim());
    expect(columns).not.toContain('token_hash');
    expect(columns).not.toContain('*');
    expect([...columns].sort()).toEqual([
      'created_at',
      'created_by',
      'expires_at',
      'id',
      'last_viewed_at',
      'report_id',
      'revoked_at',
      'revoked_by',
      'view_count',
      'workspace_id',
    ]);
    expect(chain).toContainEqual({ method: 'eq', args: ['report_id', 'r1'] });
    expect(chain).toContainEqual({ method: 'range', args: [0, PAGE_ROWS - 1] });
  });

  it('listReports reads summaries without the snapshot', async () => {
    const { client, chains } = fakeClient([{ data: [{ id: 'a' }, { id: 'b' }], error: null }]);
    expect((await listReports(client, 'p1')).map((r) => r.id)).toEqual(['b', 'a']);
    const select = chains[0]?.find((c) => c.method === 'select');
    expect(String(select?.args[0]).split(',').map((c) => c.trim())).toEqual(['id', 'project_id', 'title', 'created_by', 'created_at']);
    expect(chains[0]).toContainEqual({ method: 'eq', args: ['project_id', 'p1'] });
  });

  it('createReportLink returns the RPC row once, renamed', async () => {
    const row = { link_id: 'link-1', token: TOKEN, expires_at: '2027-01-03T12:00:00+00:00' };
    const { client, rpcs, chains } = fakeClient([{ data: [row], error: null }]);
    await expect(createReportLink(client, 'r1', '2027-01-03T11:59:00.000Z')).resolves.toEqual({
      linkId: 'link-1',
      token: TOKEN,
      expiresAt: '2027-01-03T12:00:00+00:00',
    });
    expect(rpcs).toEqual([{ name: 'create_project_report_link', args: { p_report_id: 'r1', p_expires_at: '2027-01-03T11:59:00.000Z' } }]);
    expect(chains).toEqual([]);
  });

  it('createReportLink fails without a row, and passes the database’s refusals on', async () => {
    const empty = fakeClient([{ data: [], error: null }]);
    expect((await problemOf(createReportLink(empty.client, 'r1', 'x'))).problem.kind).toBe('notFound');
    const tooMany = fakeClient([{ data: null, error: { code: '54000', message: 'this report already has 10 active links; revoke one first' } }]);
    expect((await problemOf(createReportLink(tooMany.client, 'r1', 'x'))).problem).toMatchObject({ kind: 'invalid', code: '54000' });
    const tooLong = fakeClient([{ data: null, error: { code: '22023', message: 'a link must expire within 90 days' } }]);
    expect((await problemOf(createReportLink(tooLong.client, 'r1', 'x'))).problem).toMatchObject({ kind: 'invalid', code: '22023' });
  });

  it('readSharedReport returns the payload only when it has every field', async () => {
    const report = rawSnapshot();
    const valid = { report, publishedAt: '2026-12-01T10:00:00Z', expiresAt: '2027-01-01T10:00:00Z', extra: 'ignored' };
    const ok = fakeClient([{ data: valid, error: null }]);
    expect(await readSharedReport(ok.client, TOKEN)).toStrictEqual({ report, publishedAt: valid.publishedAt, expiresAt: valid.expiresAt });
    expect(ok.rpcs).toEqual([{ name: 'read_shared_project_report', args: { p_token: TOKEN } }]);
    expect(ok.chains).toEqual([]);

    for (const data of [
      null,
      [valid],
      'report',
      42,
      { publishedAt: valid.publishedAt, expiresAt: valid.expiresAt },
      { report, expiresAt: valid.expiresAt },
      { report, publishedAt: valid.publishedAt },
      { report, publishedAt: 1, expiresAt: valid.expiresAt },
      { report, publishedAt: valid.publishedAt, expiresAt: null },
    ]) {
      const { client } = fakeClient([{ data, error: null }]);
      expect(await readSharedReport(client, TOKEN), JSON.stringify(data)).toBeNull();
    }

    const failing = fakeClient([{ data: null, error: { message: 'TypeError: Failed to fetch' } }]);
    expect((await problemOf(readSharedReport(failing.client, TOKEN))).problem.kind).toBe('network');
  });

  it('previewReport passes the options and refuses an empty answer', async () => {
    const options = reportOptions(draft(), 'UTC');
    const ok = fakeClient([{ data: rawSnapshot(), error: null }]);
    expect(await previewReport(ok.client, 'p1', options)).toEqual(rawSnapshot());
    expect(ok.rpcs).toEqual([{ name: 'preview_project_report', args: { p_project_id: 'p1', p_options: options } }]);

    const empty = fakeClient([{ data: null, error: null }]);
    expect((await problemOf(previewReport(empty.client, 'p1', options))).problem.kind).toBe('notFound');
    const refused = fakeClient([{ data: null, error: { code: '42501', message: 'permission denied' } }]);
    expect((await problemOf(previewReport(refused.client, 'p1', options))).problem.kind).toBe('permission');
  });

  it('publishReport sends the previewed snapshot and its report id, and reports a changed project as a conflict', async () => {
    const options = reportOptions(draft(), 'UTC');
    const expected = rawSnapshot() as Json;
    const ok = fakeClient([{ data: 'report-1', error: null }]);
    expect(await publishReport(ok.client, 'p1', options, expected, 'report-1')).toBe('report-1');
    expect(ok.rpcs).toEqual([
      { name: 'publish_project_report', args: { p_project_id: 'p1', p_options: options, p_expected: expected, p_report_id: 'report-1' } },
    ]);
    const stale = fakeClient([{ data: null, error: { code: '40001', message: 'the report changed since the preview' } }]);
    expect((await problemOf(publishReport(stale.client, 'p1', options, expected, 'report-2'))).problem.kind).toBe('conflict');
  });

  // Which id a retry gets (the same one, or the one an identical preview reuses) is decided by the
  // composer: `previewReportId`, tested in project-reports.test.ts.
  it('publishReport sends exactly the report id it is given: a retry with that id repeats the same request', async () => {
    const options = reportOptions(draft(), 'UTC');
    const expected = rawSnapshot() as Json;
    const { client, rpcs } = fakeClient([
      { data: null, error: { message: 'TypeError: Failed to fetch' } },
      { data: 'report-7', error: null },
    ]);
    expect((await problemOf(publishReport(client, 'p1', options, expected, 'report-7'))).problem.kind).toBe('network');
    expect(await publishReport(client, 'p1', options, expected, 'report-7')).toBe('report-7');
    expect(rpcs).toHaveLength(2);
    expect(rpcs[1]).toEqual(rpcs[0]);
    expect(rpcs.map((r) => (r.args as { p_report_id: string }).p_report_id)).toEqual(['report-7', 'report-7']);
  });

  it('previewReportInZone: once more in UTC when the database does not know the zone, returning the options used', async () => {
    const paris = reportOptions(draft(), 'Europe/Paris');
    const zone = { data: null, error: { code: '22023', message: 'unknown time zone' } };

    const known = fakeClient([{ data: rawSnapshot(), error: null }]);
    expect(await previewReportInZone(known.client, 'p1', paris)).toEqual({ options: paris, snapshot: rawSnapshot() });
    expect(known.rpcs).toHaveLength(1);

    const refused = fakeClient([zone, { data: rawSnapshot(), error: null }]);
    const result = await previewReportInZone(refused.client, 'p1', paris);
    expect(result).toEqual({ options: { ...paris, timeZone: 'UTC' }, snapshot: rawSnapshot() });
    expect(refused.rpcs.map((r) => (r.args as { p_options: { timeZone: string } }).p_options.timeZone)).toEqual(['Europe/Paris', 'UTC']);
    expect(paris.timeZone).toBe('Europe/Paris'); // the caller's options are not changed

    // Already UTC, or another refusal: no second request.
    const utc = fakeClient([zone, { data: rawSnapshot(), error: null }]);
    expect((await problemOf(previewReportInZone(utc.client, 'p1', reportOptions(draft(), 'UTC')))).problem.code).toBe('22023');
    expect(utc.rpcs).toHaveLength(1);
    const archived = fakeClient([{ data: null, error: { code: '22023', message: 'a selected milestone is not an active milestone of this project' } }]);
    expect((await problemOf(previewReportInZone(archived.client, 'p1', paris))).problem.kind).toBe('invalid');
    expect(archived.rpcs).toHaveLength(1);
  });

  it('revokeReportLink calls its RPC with the link id', async () => {
    const { client, rpcs } = fakeClient([{ data: null, error: null }]);
    await revokeReportLink(client, 'link-1');
    expect(rpcs).toEqual([{ name: 'revoke_project_report_link', args: { p_link_id: 'link-1' } }]);
  });
});

describe('projectOps: plans, links and activity', () => {
  it('setLinkedTasks only adds the missing links (ignoring duplicates) and removes the dropped ones', async () => {
    const { client, chains } = fakeClient();
    await setLinkedTasks(client, 'ws', { kind: 'milestone', id: 'm1' }, ['a', 'b'], ['b', 'c', 'c']);
    expect(chains).toEqual([
      [
        { method: 'from', args: ['project_milestone_tasks'] },
        { method: 'upsert', args: [[{ workspace_id: 'ws', milestone_id: 'm1', task_id: 'c' }], { ignoreDuplicates: true }] },
      ],
      [
        { method: 'from', args: ['project_milestone_tasks'] },
        { method: 'delete', args: [] },
        { method: 'eq', args: ['milestone_id', 'm1'] },
        { method: 'in', args: ['task_id', ['a']] },
      ],
    ]);
  });

  it('setLinkedTasks writes deliverable links to their own table', async () => {
    const { client, chains } = fakeClient();
    await setLinkedTasks(client, 'ws', { kind: 'deliverable', id: 'd1' }, ['x'], ['y']);
    expect(chains).toEqual([
      [
        { method: 'from', args: ['project_deliverable_tasks'] },
        { method: 'upsert', args: [[{ workspace_id: 'ws', deliverable_id: 'd1', task_id: 'y' }], { ignoreDuplicates: true }] },
      ],
      [
        { method: 'from', args: ['project_deliverable_tasks'] },
        { method: 'delete', args: [] },
        { method: 'eq', args: ['deliverable_id', 'd1'] },
        { method: 'in', args: ['task_id', ['x']] },
      ],
    ]);
  });

  it('setLinkedTasks sends nothing when nothing changed, and chunks long lists', async () => {
    const same = fakeClient();
    await setLinkedTasks(same.client, 'ws', { kind: 'milestone', id: 'm1' }, ['a', 'b'], ['b', 'a']);
    expect(same.chains).toEqual([]);

    const many = fakeClient();
    const ids = Array.from({ length: 150 }, (_, i) => `t${i}`);
    await setLinkedTasks(many.client, 'ws', { kind: 'milestone', id: 'm1' }, [], ids);
    const upserts = many.chains.map((chain) => chain.find((c) => c.method === 'upsert')?.args[0] as unknown[]);
    expect(upserts.map((rows) => rows.length)).toEqual([100, 50]);
  });

  it('setLinkedTasks stops at the first refusal', async () => {
    const { client, chains } = fakeClient([{ data: null, error: { code: '22023', message: 'only tasks of the same project can be linked' } }]);
    const problem = (await problemOf(setLinkedTasks(client, 'ws', { kind: 'milestone', id: 'm1' }, ['a'], ['b']))).problem;
    expect(problem).toMatchObject({ kind: 'invalid', message: 'Only tasks of the same project can be linked.' });
    expect(chains).toHaveLength(1); // the removal was not attempted
  });

  it('reorderMilestones sends the project and the whole new order', async () => {
    const ids = ['m2', 'm1', 'm3'];
    const { client, rpcs } = fakeClient([{ data: null, error: null }]);
    await reorderMilestones(client, 'p1', ids);
    expect(rpcs).toEqual([{ name: 'reorder_project_milestones', args: { p_project_id: 'p1', p_milestone_ids: ['m2', 'm1', 'm3'] } }]);
    expect((rpcs[0]?.args as { p_milestone_ids: string[] }).p_milestone_ids).not.toBe(ids);

    const stale = fakeClient([{ data: null, error: { code: '40001' } }]);
    expect((await problemOf(reorderMilestones(stale.client, 'p1', ids))).problem.kind).toBe('conflict');
  });

  it('updateMilestone names the version, and tells a conflict from a refusal', async () => {
    const saved = fakeClient([{ data: milestone('m1', { version: 3 }), error: null }]);
    expect(await updateMilestone(saved.client, 'm1', 2, { title: 'New' })).toEqual({ status: 'saved', row: milestone('m1', { version: 3 }) });
    expect(saved.chains[0]).toContainEqual({ method: 'eq', args: ['version', 2] });

    const theirs = fakeClient([{ data: null, error: null }, { data: milestone('m1', { version: 5 }), error: null }]);
    expect(await updateMilestone(theirs.client, 'm1', 2, { title: 'New' })).toEqual({ status: 'conflict', current: milestone('m1', { version: 5 }) });

    const refused = fakeClient([{ data: null, error: null }, { data: milestone('m1', { version: 2 }), error: null }]);
    expect((await problemOf(updateMilestone(refused.client, 'm1', 2, { title: 'New' }))).problem.kind).toBe('permission');
  });

  it('deleteResource treats "nothing deleted" as a refusal', async () => {
    const ok = fakeClient([{ data: null, error: null, count: 1 }]);
    await expect(deleteResource(ok.client, 'r1')).resolves.toBeUndefined();
    expect(ok.chains[0]).toContainEqual({ method: 'delete', args: [{ count: 'exact' }] });
    const none = fakeClient([{ data: null, error: null, count: 0 }]);
    expect((await problemOf(deleteResource(none.client, 'r1'))).problem.kind).toBe('permission');
  });

  it('listActivity reads the newest events, at least one and at most a page', async () => {
    const limits: unknown[] = [];
    for (const limit of [50, 0, -5, 49.9, 5000]) {
      const { client, chains } = fakeClient([{ data: [], error: null }]);
      await listActivity(client, 'p1', limit);
      limits.push(chains[0]?.find((c) => c.method === 'limit')?.args[0]);
      expect(chains[0]).toContainEqual({ method: 'order', args: ['created_at', { ascending: false }] });
    }
    expect(limits).toEqual([50, 1, 1, 49, PAGE_ROWS]);
  });
});
