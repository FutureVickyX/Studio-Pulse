/// <reference types="vite/client" />
// The project views import the '@studio-pulse/ui' entry, which loads an SVG asset; the reference
// above gives the root type check the asset module types the web app's tsconfig has.

/**
 * Project operations views (Phase 4A), rendered to static markup: the client report document
 * (what a client sees through a share link), external links, the tabs that show stored links
 * and activity, the task picker and the milestone and deliverable dialogs. Everything a user
 * typed must come out as text, never as markup, and only the report snapshot's known fields may
 * reach the page. The save rules behind the dialogs are tested in project-plan.test.ts.
 */

import { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { StudioPulseClient } from '@studio-pulse/database';

import { WorkspaceContext, keys } from '../../../apps/web/src/app/workspace';
import type { WorkspaceContextValue } from '../../../apps/web/src/app/workspace';
import { formatLongDay } from '../../../apps/web/src/lib/format';
import type { Project, Task } from '../../../apps/web/src/lib/model';
import { parseReportSnapshot } from '../../../apps/web/src/lib/projectModel';
import type { Deliverable, DeliverableItem, Milestone, ProjectActivity, ReportSnapshot, Resource } from '../../../apps/web/src/lib/projectModel';
import { clearQueries, seedQueryData } from '../../../apps/web/src/lib/store';
import type { QueryResult } from '../../../apps/web/src/lib/store';
import { ProjectsView } from '../../../apps/web/src/views/ProjectsView';
import { ActivityList } from '../../../apps/web/src/views/project/ActivityTab';
import { ExternalLink, ProjectTabs, TaskPicker, safeHref } from '../../../apps/web/src/views/project/common';
import { DeliverableDialog } from '../../../apps/web/src/views/project/DeliverablesTab';
import { MilestoneDialog } from '../../../apps/web/src/views/project/MilestonesTab';
import { ReportDocument } from '../../../apps/web/src/views/project/ReportDocument';
import { ResourcesTab } from '../../../apps/web/src/views/project/ResourcesTab';
import { SharedReportPage } from '../../../apps/web/src/views/project/SharedReportPage';

const SCRIPT = '<script>alert(1)</script>';
const IMG = '<img src=x onerror=alert(1)>';
const T0 = '2026-11-01T09:00:00.000Z';

/**
 * No raw tag that could run script; escaped text (`&lt;img … onerror=…&gt;`) is fine. A "<" in
 * text is always escaped, so `<[^>]*` only ever starts at a real tag.
 */
function expectNoInjectedMarkup(html: string): void {
  expect(html).not.toMatch(/<script/i);
  expect(html).not.toMatch(/<img/i);
  expect(html).not.toMatch(/<[^>]*\son\w+\s*=/i);
  expect(html).not.toMatch(/href="\s*(javascript|data|vbscript|file):/i);
}

function parsed(value: unknown): ReportSnapshot {
  const report = parseReportSnapshot(value);
  if (!report) throw new Error('fixture snapshot must parse');
  return report;
}

/** A snapshot carrying hostile text everywhere, plus keys a report must never show. */
function hostileSnapshot(): Record<string, unknown> {
  return {
    formatVersion: 1,
    title: SCRIPT,
    internalNotes: 'SECRET-ROOT-NOTES',
    email: 'SECRET-EMAIL',
    project: { name: IMG, status: 'active', startDate: '2026-10-01', dueDate: '2027-01-31', internal_notes: 'SECRET-PROJECT' },
    message: `${IMG} and ${SCRIPT}`,
    milestones: {
      completed: [{ title: `Kickoff ${SCRIPT}`, description: IMG, completedOn: '2026-10-06', internal_notes: 'SECRET-MILESTONE' }],
      upcoming: [{ title: `Design ${IMG}`, status: 'in_progress', targetDate: '2026-12-15', owner_id: 'SECRET-OWNER' }],
    },
    deliverables: {
      completed: [{ title: `Moodboard ${SCRIPT}`, milestone: IMG, deliveredOn: '2026-10-20', delivery_url: 'javascript:SECRET' }],
      pending: [{ title: 'Homepage', status: 'internal_review', dueDate: '2026-12-12', description: SCRIPT, checklist: ['SECRET-ITEM'] }],
    },
    notes: [{ title: `Note ${IMG}`, body: `${SCRIPT}\n${IMG}\nline three`, id: 'SECRET-NOTE-ID' }],
  };
}

// ---------------------------------------------------------------------------------------------
// The report document (also the public share-link page's body)
// ---------------------------------------------------------------------------------------------

describe('ReportDocument', () => {
  it('renders every user-written value as escaped text', () => {
    const html = renderToStaticMarkup(createElement(ReportDocument, { report: parsed(hostileSnapshot()) }));
    expectNoInjectedMarkup(html);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('<h1 class="web-report-doc__title">&lt;script&gt;alert(1)&lt;/script&gt;</h1>');
    // Note bodies keep their line breaks as text; nothing is interpreted.
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;\n&lt;img src=x onerror=alert(1)&gt;\nline three');
  });

  it('shows only the snapshot’s known fields', () => {
    const raw = hostileSnapshot();
    expect(JSON.stringify(raw)).toContain('SECRET');
    const html = renderToStaticMarkup(createElement(ReportDocument, { report: parsed(raw) }));
    expect(html).not.toContain('SECRET');
    // Even an unparsed object with extra keys renders only the fields the document knows.
    const unparsed = { ...parsed(raw), internalNotes: 'SECRET-UNPARSED' } as ReportSnapshot;
    expect(renderToStaticMarkup(createElement(ReportDocument, { report: unparsed }))).not.toContain('SECRET');
  });

  it('lays out the sections, facts and the publication date', () => {
    const report = parsed({
      formatVersion: 1,
      title: 'December update',
      project: { name: 'Website', status: 'on_hold', startDate: '2026-10-01', dueDate: null },
      message: 'Hello',
      milestones: { completed: [{ title: 'Kickoff', completedOn: '2026-10-06' }], upcoming: [{ title: 'Design', status: 'planned' }] },
      deliverables: { completed: [], pending: [{ title: 'Homepage', status: 'ready_for_delivery', dueDate: '2026-12-12' }] },
      notes: [{ title: 'Next steps', body: 'Review on Friday' }],
    });
    const html = renderToStaticMarkup(createElement(ReportDocument, { report, publishedAt: '2026-12-01T10:00:00Z', printable: true, label: 'Preview' }));
    expect(html).toContain('aria-label="Preview"');
    expect(html).toContain('data-printable="true"');
    expect(html).toContain('<dd>On hold</dd>');
    expect(html).toContain(`<dd>${formatLongDay('2026-10-01')}</dd>`);
    expect(html).not.toContain('<dt>Due</dt>');
    expect(html).toContain('<dt>Published</dt>');
    expect(html).toContain('Completed milestones');
    expect(html).toContain(`Completed ${formatLongDay('2026-10-06')}`);
    expect(html).toContain('Upcoming milestones');
    expect(html).not.toContain('>Delivered<');
    expect(html).toContain(`Ready for delivery, due ${formatLongDay('2026-12-12')}`);
    expect(html).toContain('Next steps');
    expect(html).not.toContain('This report has no content.');
  });

  it('says when a report is empty', () => {
    const report = parsed({ formatVersion: 1, title: 'Empty', project: { name: 'Website', status: 'active' } });
    const html = renderToStaticMarkup(createElement(ReportDocument, { report }));
    expect(html).toContain('This report has no content.');
    expect(html).not.toContain('data-printable');
    expect(html).not.toContain('<dt>Published</dt>');
  });
});

describe('SharedReportPage (server render)', () => {
  it('starts in its loading state and makes no request while rendering', () => {
    const rpc = vi.fn();
    const from = vi.fn();
    const client = { rpc, from } as unknown as StudioPulseClient;
    const html = renderToStaticMarkup(createElement(SharedReportPage, { client, token: 'a'.repeat(64) }));
    expect(html).toContain('Client report');
    expect(html).toContain('Loading the report');
    expect(html).not.toContain('a'.repeat(64));
    expect(rpc).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------
// External links
// ---------------------------------------------------------------------------------------------

describe('ExternalLink and safeHref', () => {
  it('opens a safe web link in a new tab without a referrer or opener', () => {
    const html = renderToStaticMarkup(createElement(ExternalLink, { url: 'https://www.figma.com/file/abc?node=1#x' }));
    expect(html).toMatch(/^<a /);
    expect(html).toContain('href="https://www.figma.com/file/abc?node=1#x"');
    expect(html).toContain('target="_blank"');
    const rel = /rel="([^"]*)"/.exec(html)?.[1]?.split(/\s+/) ?? [];
    expect(rel).toContain('noopener');
    expect(rel).toContain('noreferrer');
    expect(html).toContain('figma.com'); // the host is the label
    expect(html).toContain('(opens in a new tab)');
  });

  it('shows anything that is not a safe web link as text, without an href', () => {
    for (const url of [
      'javascript:alert(1)',
      'JavaScript:alert(document.cookie)',
      ' javascript:alert(1)',
      `data:text/html,${SCRIPT}`,
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'https://user:pass@evil.example/x',
      'https://evil.example\\@good.example',
      'example.com', // stored values must already be normalized
      '',
    ]) {
      const html = renderToStaticMarkup(createElement(ExternalLink, { url, className: 'web-resource__title' }));
      expect(html, url).not.toContain('<a');
      expect(html, url).not.toContain('href');
      expect(html, url).toMatch(/^<span class="web-resource__title">/);
      expectNoInjectedMarkup(html);
    }
  });

  it('renders its children as the label, escaped', () => {
    const html = renderToStaticMarkup(createElement(ExternalLink, { url: 'https://github.com/org/repo' }, SCRIPT));
    expect(html).toContain('href="https://github.com/org/repo"');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expectNoInjectedMarkup(html);
  });

  it('safeHref keeps only values that are already safe, normalized web links', () => {
    expect(safeHref('https://example.com/a')).toBe('https://example.com/a');
    expect(safeHref('http://example.com')).toBe('http://example.com');
    for (const url of [null, undefined, '', 'example.com', ' https://example.com', 'javascript:alert(1)', 'https://u:p@example.com']) {
      expect(safeHref(url), String(url)).toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Views that read the workspace (rendered inside a WorkspaceContext provider)
// ---------------------------------------------------------------------------------------------

const NAMES: Record<string, string> = { u1: 'Ana Member', u2: 'Bea Lead' };

function workspace(role: 'owner' | 'admin' | 'member' = 'member'): WorkspaceContextValue {
  return {
    client: {} as StudioPulseClient,
    user: { id: 'u1', email: null, displayName: 'Ana Member' },
    workspace: { id: 'ws', name: 'Studio', role, timeEntryVisibility: 'private' },
    workspaces: [],
    members: [],
    nav: { location: { route: { name: 'project', id: 'p1' }, taskId: null }, navigate: vi.fn(), openTask: vi.fn() },
    memberName: (id: string | null | undefined) => (id ? (NAMES[id] ?? 'Former member') : 'Someone'),
    selectWorkspace: vi.fn(),
    reloadWorkspaces: vi.fn(async () => undefined),
    signOut: vi.fn(async () => undefined),
  } as unknown as WorkspaceContextValue;
}

function renderIn(element: ReactElement, role: 'owner' | 'admin' | 'member' = 'member'): string {
  return renderToStaticMarkup(createElement(WorkspaceContext.Provider, { value: workspace(role) }, element));
}

function project(over: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    workspace_id: 'ws',
    name: 'Website',
    description: '',
    status: 'active',
    created_by: 'u2',
    created_at: T0,
    updated_at: T0,
    lead_id: 'u2',
    start_date: null,
    due_date: null,
    version: 1,
    ...over,
  };
}

function resource(id: string, over: Partial<Resource> = {}): Resource {
  return {
    id,
    workspace_id: 'ws',
    project_id: 'p1',
    title: `Link ${id}`,
    url: 'https://example.com',
    kind: 'other',
    description: '',
    created_by: 'u2',
    version: 1,
    created_at: T0,
    updated_at: T0,
    ...over,
  };
}

afterEach(() => clearQueries());

describe('Project list controls', () => {
  it('uses the selected project’s non-archived tasks for the accessible count and segments', () => {
    seedQueryData(keys.projects('ws'), [project()]);
    seedQueryData(keys.tasks('ws'), [
      task('done', { status: 'done' }), task('open'), task('archive', { status: 'archived' }),
      task('other', { project_id: 'p2', status: 'done' }),
    ]);
    const html = renderIn(createElement(ProjectsView));
    expect(html).toContain('aria-label="Search projects"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-valuetext="1 of 2"');
    expect(html).toContain('1/2');
    expect(html.match(/class="sp-progress__track"/g)).toHaveLength(2);
  });

  it('distinguishes unavailable task counts from a loaded, empty project', () => {
    seedQueryData(keys.projects('ws'), [project()]);
    const loading = renderIn(createElement(ProjectsView));
    expect(loading).toContain('Task counts unavailable');
    expect(loading).not.toContain('role="progressbar"');
    seedQueryData(keys.tasks('ws'), []);
    const empty = renderIn(createElement(ProjectsView));
    expect(empty).toContain('No tasks yet');
    expect(empty).not.toContain('role="progressbar"');
  });
});

describe('ProjectTabs', () => {
  it('links every tab to its own address and marks the open one', () => {
    const html = renderIn(createElement(ProjectTabs, { projectId: 'p1', tab: 'milestones' }));
    for (const suffix of ['', '/tasks', '/milestones', '/resources', '/deliverables', '/time', '/activity', '/reports']) {
      expect(html).toContain(`href="#/projects/p1${suffix}"`);
    }
    expect(html).not.toContain('href="#/projects/p1/overview"');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/href="#\/projects\/p1\/milestones" aria-current="page"/);
  });
});

describe('ResourcesTab', () => {
  it('renders stored links safely: escaped titles, no href for unsafe values, new-tab links for safe ones', () => {
    seedQueryData(keys.resources('ws', 'p1'), [
      resource('r1', { title: `Board ${SCRIPT}`, url: 'https://www.figma.com/file/abc', kind: 'figma', description: IMG }),
      // The database refuses these; the view must not trust that alone.
      resource('r2', { title: 'Stored script link', url: 'javascript:alert(1)' }),
      resource('r3', { title: 'Stored credentials link', url: 'https://user:pass@evil.example/x' }),
      resource('r4', { title: 'Mine', url: 'https://github.com/org/repo', kind: 'github', created_by: 'u1' }),
    ]);
    const html = renderIn(createElement(ResourcesTab, { project: project() }));
    expectNoInjectedMarkup(html);
    expect(html).toContain('Board &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('href="https://www.figma.com/file/abc"');
    expect(html).toContain('href="https://github.com/org/repo"');
    expect(html).not.toContain('evil.example/x"');
    // Exactly the two safe links are anchors, each opening a new tab without referrer or opener.
    const anchors = html.match(/<a [^>]*>/g) ?? [];
    expect(anchors).toHaveLength(2);
    for (const a of anchors) {
      expect(a).toContain('target="_blank"');
      expect(a).toMatch(/rel="[^"]*\bnoopener\b[^"]*"/);
      expect(a).toMatch(/rel="[^"]*\bnoreferrer\b[^"]*"/);
    }
    expect(html).toContain('Added by Bea Lead');
    // A member (not the lead) edits only the links they added.
    expect(html).toContain('Edit “Mine”');
    expect(html).not.toContain('Edit “Board');
    expect(html).toContain('Add link');
  });

  it('offers no changes on an archived project', () => {
    seedQueryData(keys.resources('ws', 'p1'), [resource('r1', { created_by: 'u1' })]);
    const html = renderIn(createElement(ResourcesTab, { project: project({ status: 'archived' }) }), 'owner');
    expect(html).not.toContain('Add link');
    expect(html).not.toContain('Edit “');
  });
});

describe('ActivityList', () => {
  it('names the actor and describes the event as escaped text', () => {
    const events: ProjectActivity[] = [
      { id: 'e1', workspace_id: 'ws', project_id: 'p1', actor_id: 'u2', kind: 'deliverable_created', subject_id: 'd1', payload: { title: SCRIPT }, created_at: T0 },
      { id: 'e2', workspace_id: 'ws', project_id: 'p1', actor_id: null, kind: 'resource_added', subject_id: 'r1', payload: { title: IMG, kind: 'figma' }, created_at: T0 },
    ];
    const html = renderIn(createElement(ActivityList, { events }));
    expectNoInjectedMarkup(html);
    expect(html).toContain('Bea Lead');
    expect(html).toContain('added the deliverable “&lt;script&gt;alert(1)&lt;/script&gt;”');
    expect(html).toContain('Someone');
    expect(html).toContain('added the Figma link “&lt;img src=x onerror=alert(1)&gt;”');
    expect(html).toContain(`dateTime="${T0}"`);
  });
});

// ---------------------------------------------------------------------------------------------
// The task picker and the milestone and deliverable dialogs
// ---------------------------------------------------------------------------------------------

function task(id: string, over: Partial<Task> = {}): Task {
  return {
    id,
    workspace_id: 'ws',
    project_id: 'p1',
    title: `Task ${id}`,
    description: '',
    status: 'todo',
    priority: 'normal',
    assignee_id: null,
    created_by: 'u2',
    due_date: null,
    start_date: null,
    estimated_minutes: null,
    completed_at: null,
    created_at: T0,
    updated_at: T0,
    version: 1,
    ...over,
  };
}

function milestone(over: Partial<Milestone> = {}): Milestone {
  return {
    id: 'm1',
    workspace_id: 'ws',
    project_id: 'p1',
    title: 'Design phase',
    description: '',
    internal_notes: '',
    status: 'in_progress',
    target_date: null,
    owner_id: 'u2',
    position: 0,
    completed_at: null,
    archived_at: null,
    created_by: 'u2',
    version: 1,
    created_at: T0,
    updated_at: T0,
    ...over,
  };
}

function deliverable(over: Partial<Deliverable> = {}): Deliverable {
  return {
    id: 'd1',
    workspace_id: 'ws',
    project_id: 'p1',
    milestone_id: null,
    title: 'Homepage',
    description: '',
    status: 'in_progress',
    owner_id: 'u1',
    due_date: null,
    delivery_url: null,
    delivered_at: null,
    archived_at: null,
    created_by: 'u2',
    version: 1,
    created_at: T0,
    updated_at: T0,
    ...over,
  };
}

function item(id: string, over: Partial<DeliverableItem> = {}): DeliverableItem {
  return { id, workspace_id: 'ws', deliverable_id: 'd1', title: `Step ${id}`, done: false, position: 0, created_by: 'u2', created_at: T0, updated_at: T0, ...over };
}

function tasksResult(data: Task[] | undefined, problem: QueryResult<Task[]>['problem'] = null): QueryResult<Task[]> {
  return { data, problem, loading: data === undefined && problem === null, reload: vi.fn(async () => undefined) };
}

const TASKS = [task('t1', { title: 'Wireframes' }), task('t2', { title: 'Copy' }), task('t9', { project_id: 'p2', title: 'Elsewhere' })];

/** The footer buttons, as Button renders their labels. */
const SAVE = '<span>Save</span>';
const RESTORE = '<span>Restore</span>';
const CLOSE = '<span>Close</span>';

/** The <input> tags of the checkboxes in `html`. */
function checkboxes(html: string): string[] {
  return html.match(/<input type="checkbox"[^>]*>/g) ?? [];
}

/** The opening tag of the element with this id (an <input>, <select> or <textarea>). */
function tagWithId(html: string, id: string): string {
  return new RegExp(`<(input|select|textarea)[^>]*id="${id}"[^>]*>`).exec(html)?.[0] ?? '';
}

/** The text of the <textarea> with this id. */
function textareaText(html: string, id: string): string | undefined {
  return new RegExp(`<textarea[^>]*id="${id}"[^>]*>([^<]*)</textarea>`).exec(html)?.[1];
}

/** The value of the selected <option> of the <select> with this id. */
function selectedOption(html: string, id: string): string | undefined {
  const select = new RegExp(`<select[^>]*id="${id}"[^>]*>(.*?)</select>`).exec(html)?.[1] ?? '';
  return /<option value="([^"]*)" selected=""/.exec(select)?.[1];
}

describe('TaskPicker', () => {
  const base = { projectId: 'p1', value: [] as string[], onChange: vi.fn(), onRetry: vi.fn() };

  it('shows a loading state, not “no tasks”, while the tasks load', () => {
    const html = renderIn(createElement(TaskPicker, { ...base, tasks: undefined, problem: null }));
    expect(html).toContain('aria-label="Loading tasks"');
    expect(html).not.toContain('no tasks to link');
    expect(checkboxes(html)).toHaveLength(0);
  });

  it('shows the problem with a retry, not “no tasks”, when the tasks failed to load', () => {
    const html = renderIn(createElement(TaskPicker, { ...base, tasks: undefined, problem: { kind: 'network', message: 'You’re offline.' } }));
    expect(html).toContain('Couldn’t load the tasks');
    expect(html).toContain('You’re offline.');
    expect(html).toContain('Retry');
    expect(html).not.toContain('no tasks to link');
    expect(html).not.toContain('Loading tasks');
  });

  it('keeps the loaded list next to a failed reload', () => {
    const html = renderIn(createElement(TaskPicker, { ...base, tasks: TASKS, problem: { kind: 'network', message: 'You’re offline.' } }));
    expect(html).toContain('Couldn’t load the tasks');
    expect(html).toContain('Wireframes');
  });

  it('says the project has no tasks only once the list has loaded', () => {
    const html = renderIn(createElement(TaskPicker, { ...base, tasks: [task('t9', { project_id: 'p2' })], problem: null }));
    expect(html).toContain('This project has no tasks to link yet.');
  });

  it('offers the project’s tasks only, ticked as linked', () => {
    const html = renderIn(createElement(TaskPicker, { ...base, tasks: TASKS, problem: null, value: ['t2'] }));
    expect(html).toContain('Wireframes');
    expect(html).not.toContain('Elsewhere');
    const boxes = checkboxes(html);
    expect(boxes).toHaveLength(2);
    expect(boxes.filter((b) => b.includes('checked'))).toHaveLength(1);
    expect(boxes.some((b) => b.includes('disabled'))).toBe(false);
    expect(html).toContain('1 linked.');
    expect(html).not.toContain('no longer in this project');
  });

  it('counts only the ticked tasks it offers, and says when a ticked one is no longer in the project', () => {
    // t9 was linked, then moved to project p2; t8 was deleted.
    const one = renderIn(createElement(TaskPicker, { ...base, tasks: TASKS, problem: null, value: ['t2', 't9'] }));
    expect(one).toContain('1 linked.');
    expect(one).toContain('One ticked task is no longer in this project.');
    expect(one).not.toContain('Elsewhere');
    const two = renderIn(createElement(TaskPicker, { ...base, tasks: TASKS, problem: null, value: ['t1', 't2', 't9', 't8'] }));
    expect(two).toContain('2 linked.');
    expect(two).toContain('2 ticked tasks are no longer in this project.');
  });
});

describe('MilestoneDialog', () => {
  const props = { project: project(), tasks: tasksResult(TASKS), onClose: vi.fn() };

  it('edits an active milestone for a project editor', () => {
    const row = milestone();
    const html = renderIn(createElement(MilestoneDialog, { ...props, milestone: row, plan: { milestones: [row], taskLinks: [] }, canPlan: true }));
    expect(html).toContain('Edit milestone');
    expect(html).toContain(SAVE);
    expect(html).not.toContain(RESTORE);
    expect(checkboxes(html).every((b) => !b.includes('disabled'))).toBe(true);
  });

  it('is read-only while archived, offering an editor only Restore', () => {
    const row = milestone({ archived_at: T0 });
    const html = renderIn(createElement(MilestoneDialog, { ...props, milestone: row, plan: { milestones: [row], taskLinks: [] }, canPlan: true }));
    expect(html).toContain('Read-only while archived. Restore it to make changes.');
    expect(html).toContain(RESTORE);
    expect(html).not.toContain(SAVE);
    expect(html).toContain(CLOSE);
    expect(html).toMatch(/<input[^>]*id="milestone-title"[^>]*readOnly=""/);
    // Linked tasks can't be changed either.
    expect(checkboxes(html).length).toBeGreaterThan(0);
    expect(checkboxes(html).every((b) => b.includes('disabled'))).toBe(true);
  });

  it('turns read-only when the plan shows it archived after the dialog opened', () => {
    const opened = milestone({ version: 1 });
    const now = milestone({ version: 2, archived_at: T0 });
    const html = renderIn(createElement(MilestoneDialog, { ...props, milestone: opened, plan: { milestones: [now], taskLinks: [] }, canPlan: true }));
    expect(html).toContain('Read-only while archived');
    expect(html).not.toContain(SAVE);
  });

  it('offers no Restore to someone who can’t plan', () => {
    const row = milestone({ archived_at: T0 });
    const html = renderIn(createElement(MilestoneDialog, { ...props, milestone: row, plan: { milestones: [row], taskLinks: [] }, canPlan: false }));
    expect(html).toContain('Archived milestones are read-only.');
    expect(html).not.toContain(RESTORE);
    expect(html).not.toContain(SAVE);
  });

  it('read-only, shows the stored row’s values, not the ones it was opened with', () => {
    // Opened from a list that had not caught up; the plan now has the archived, renamed row.
    const opened = milestone({ version: 1, title: 'Design phase', description: 'Opened text', internal_notes: 'Opened notes', status: 'in_progress' });
    const now = milestone({ version: 2, archived_at: T0, title: 'Design final', description: 'Stored text', internal_notes: 'Stored notes', status: 'completed' });
    const html = renderIn(createElement(MilestoneDialog, { ...props, milestone: opened, plan: { milestones: [now], taskLinks: [] }, canPlan: true }));
    expect(tagWithId(html, 'milestone-title')).toContain('value="Design final"');
    expect(textareaText(html, 'milestone-description')).toBe('Stored text');
    expect(textareaText(html, 'milestone-notes')).toBe('Stored notes');
    expect(selectedOption(html, 'milestone-status')).toBe('completed');
    expect(html).not.toContain('Opened');
  });

  it('while editable, keeps the values it was opened with (a teammate’s save is reported as a conflict on Save)', () => {
    const opened = milestone({ version: 1, title: 'Design phase', status: 'in_progress' });
    const now = milestone({ version: 2, title: 'Renamed meanwhile', status: 'completed' });
    const html = renderIn(createElement(MilestoneDialog, { ...props, milestone: opened, plan: { milestones: [now], taskLinks: [] }, canPlan: true }));
    expect(html).toContain(SAVE);
    expect(tagWithId(html, 'milestone-title')).toContain('value="Design phase"');
    expect(selectedOption(html, 'milestone-status')).toBe('in_progress');
  });
});

describe('DeliverableDialog', () => {
  const props = { project: project(), milestones: [milestone()], tasks: tasksResult(TASKS), archivedProject: false, onClose: vi.fn() };
  const plan = (row: Deliverable) => ({
    deliverables: [row],
    taskLinks: [{ deliverable_id: row.id, task_id: 't1', workspace_id: 'ws', created_at: T0 }],
    items: [item('i1', { title: 'Export the assets' }), item('i2', { title: 'Check the links', done: true, position: 1 })],
  });

  it('lets the responsible member work on it, but not move or reassign it', () => {
    const row = deliverable({ owner_id: 'u1' });
    const html = renderIn(createElement(DeliverableDialog, { ...props, deliverable: row, plan: plan(row), editor: false }));
    expect(html).toContain('Edit deliverable');
    expect(html).toContain(SAVE);
    expect(html).not.toContain('Archive…');
    expect(html).toContain('The project lead or an owner or admin reassigns it.');
    expect(html).toMatch(/<select[^>]*id="deliverable-milestone"[^>]*disabled=""/);
    expect(html).toMatch(/<select[^>]*id="deliverable-owner"[^>]*disabled=""/);
    expect(html).toContain('aria-label="New checklist item"');
  });

  it('is read-only while archived: no Save, no checklist or task-link changes; an editor gets Restore', () => {
    const row = deliverable({ archived_at: T0 });
    const html = renderIn(createElement(DeliverableDialog, { ...props, deliverable: row, plan: plan(row), editor: true }));
    expect(html).toContain('Read-only while archived. Restore it to make changes.');
    expect(html).toContain(RESTORE);
    expect(html).not.toContain('Archive…');
    expect(html).not.toContain(SAVE);
    expect(html).toContain(CLOSE);
    expect(html).not.toContain('aria-label="New checklist item"');
    expect(html).not.toContain('Remove “Export the assets”');
    expect(html).toContain('Export the assets');
    // Checklist items and linked tasks are shown, none of them changeable.
    const boxes = checkboxes(html);
    expect(boxes.length).toBeGreaterThanOrEqual(4);
    expect(boxes.every((b) => b.includes('disabled'))).toBe(true);
    expect(html).toMatch(/<select[^>]*id="deliverable-status"[^>]*disabled=""/);
  });

  it('gives the responsible member nothing to change on an archived deliverable', () => {
    const row = deliverable({ owner_id: 'u1', archived_at: T0 });
    const html = renderIn(createElement(DeliverableDialog, { ...props, deliverable: row, plan: plan(row), editor: false }));
    expect(html).toContain('Archived deliverables are read-only.');
    expect(html).not.toContain(RESTORE);
    expect(html).not.toContain(SAVE);
    expect(html).not.toContain('aria-label="New checklist item"');
  });

  it('turns read-only when the list shows it archived after the dialog opened', () => {
    const opened = deliverable({ version: 1 });
    const now = deliverable({ version: 2, archived_at: T0 });
    const html = renderIn(createElement(DeliverableDialog, { ...props, deliverable: opened, plan: plan(now), editor: true }));
    expect(html).toContain('Read-only while archived');
    expect(html).toContain(RESTORE);
    expect(html).not.toContain(SAVE);
  });

  it('read-only, shows the stored row’s values, not the ones it was opened with', () => {
    const opened = deliverable({ version: 1, title: 'Homepage', description: 'Opened text', status: 'in_progress', milestone_id: null });
    const now = deliverable({ version: 2, archived_at: T0, title: 'Homepage final', description: 'Stored text', status: 'delivered', milestone_id: 'm1' });
    const html = renderIn(createElement(DeliverableDialog, { ...props, deliverable: opened, plan: plan(now), editor: true }));
    expect(html).toContain('Read-only while archived');
    expect(tagWithId(html, 'deliverable-title')).toContain('value="Homepage final"');
    expect(textareaText(html, 'deliverable-description')).toBe('Stored text');
    expect(selectedOption(html, 'deliverable-status')).toBe('delivered');
    expect(selectedOption(html, 'deliverable-milestone')).toBe('m1');
    expect(html).not.toContain('Opened text');
  });

  it('while editable, keeps the values it was opened with', () => {
    const opened = deliverable({ version: 1, title: 'Homepage', status: 'in_progress' });
    const now = deliverable({ version: 2, title: 'Renamed meanwhile', status: 'delivered' });
    const html = renderIn(createElement(DeliverableDialog, { ...props, deliverable: opened, plan: plan(now), editor: true }));
    expect(html).toContain(SAVE);
    expect(tagWithId(html, 'deliverable-title')).toContain('value="Homepage"');
    expect(selectedOption(html, 'deliverable-status')).toBe('in_progress');
  });

  it('shows the task picker loading instead of “no tasks” while the tasks load', () => {
    const row = deliverable();
    const html = renderIn(createElement(DeliverableDialog, { ...props, tasks: tasksResult(undefined), deliverable: row, plan: plan(row), editor: true }));
    expect(html).toContain('aria-label="Loading tasks"');
    expect(html).not.toContain('no tasks to link');
  });
});
