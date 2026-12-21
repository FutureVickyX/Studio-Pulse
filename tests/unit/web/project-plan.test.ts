/**
 * The decisions behind the milestone and deliverable dialogs, the Activity tab's "Show older" and
 * the project tab bar (apps/web/src/views/project/planEdit.ts). The views only wire these to
 * clicks, so the rules that keep a save from overwriting a teammate's change, from failing on a
 * task moved meanwhile, or from forgetting a link step that half-applied, are checked here without
 * a DOM.
 */

import { describe, expect, it } from 'vitest';

import type { Deliverable, Milestone } from '../../../apps/web/src/lib/projectModel';
import {
  activityPage,
  afterLinkStep,
  changedFields,
  deliverablePatch,
  latestRow,
  linkChanges,
  milestonePatch,
  reassignsWithoutRight,
  tabBarAboveView,
  tasksOfProject,
  withPlanRow,
} from '../../../apps/web/src/views/project/planEdit';
import type { DeliverableFields, MilestoneFields } from '../../../apps/web/src/views/project/planEdit';

const T0 = '2026-11-01T09:00:00.000Z';

function milestone(over: Partial<Milestone> = {}): Milestone {
  return {
    id: 'm1',
    workspace_id: 'ws',
    project_id: 'p1',
    title: 'Design',
    description: '',
    internal_notes: '',
    status: 'planned',
    target_date: '2026-12-15',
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
    milestone_id: 'm1',
    title: 'Homepage',
    description: '',
    status: 'in_progress',
    owner_id: 'u1',
    due_date: '2026-12-12',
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

/** What the dialog's form holds, filled from `row` as the dialog does when it opens. */
function milestoneForm(row: Milestone, over: Partial<MilestoneFields> = {}): MilestoneFields {
  const { title, description, internal_notes, status, target_date, owner_id } = row;
  return { title, description, internal_notes, status, target_date, owner_id, ...over };
}

function deliverableForm(row: Deliverable, over: Partial<DeliverableFields> = {}): DeliverableFields {
  const { title, description, status, due_date, delivery_url, milestone_id, owner_id } = row;
  return { title, description, status, due_date, delivery_url, milestone_id, owner_id, ...over };
}

// ---------------------------------------------------------------------------------------------
// Which fields a save sends
// ---------------------------------------------------------------------------------------------

describe('changedFields', () => {
  it('keeps only the listed fields whose value differs from the base', () => {
    type Row = { a: number; b: string; c: string | null; d: boolean };
    const base: Row = { a: 1, b: 'x', c: null, d: true };
    const all = ['a', 'b', 'c', 'd'] as const;
    expect(changedFields<Row, keyof Row>(base, { ...base }, all)).toEqual({});
    expect(changedFields<Row, keyof Row>(base, { ...base, b: 'y', c: 'now' }, all)).toEqual({ b: 'y', c: 'now' });
    // A field left out of `keys` is never sent, changed or not.
    expect(changedFields<Row, 'a' | 'b'>(base, { ...base, a: 2, d: false }, ['a', 'b'])).toEqual({ a: 2 });
    // Cleared to null is a change.
    expect(changedFields<Row, 'c'>({ c: 'was' }, { ...base, c: null }, ['c'])).toEqual({ c: null });
  });

  it('compares text trimmed on both sides, and sends the form’s value when it did change', () => {
    type Row = { title: string; note: string | null };
    // Stored with a tab (the database's btrim keeps it), shown and sent trimmed by the dialog.
    const base: Row = { title: 'Homepage\t', note: null };
    expect(changedFields<Row, keyof Row>(base, { title: 'Homepage', note: null }, ['title', 'note'])).toEqual({});
    expect(changedFields<Row, keyof Row>(base, { title: 'Home page', note: null }, ['title', 'note'])).toEqual({ title: 'Home page' });
    // Blank text is still not null.
    expect(changedFields<Row, 'note'>({ note: null }, { title: '', note: '' }, ['note'])).toEqual({ note: '' });
  });
});

describe('milestonePatch', () => {
  it('is empty when nothing was edited', () => {
    const row = milestone();
    expect(milestonePatch(row, milestoneForm(row))).toEqual({});
  });

  it('over a teammate’s newer version, sends only what this user changed', () => {
    const base = milestone();
    // The user renamed it; meanwhile a teammate moved the date and reassigned it.
    const theirs = milestone({ version: 2, target_date: '2027-01-10', owner_id: 'u3' });
    const patch = milestonePatch(base, milestoneForm(base, { title: 'Design system' }));
    expect(patch).toEqual({ title: 'Design system' });
    // Applied to their row, their date and owner survive.
    expect({ ...theirs, ...patch }).toMatchObject({ title: 'Design system', target_date: '2027-01-10', owner_id: 'u3' });
  });

  it('sends a cleared date or owner', () => {
    const base = milestone();
    expect(milestonePatch(base, milestoneForm(base, { target_date: null, owner_id: null }))).toEqual({ target_date: null, owner_id: null });
  });

  it('leaves out an untouched title whose stored copy has whitespace the dialog trims', () => {
    // A teammate renamed it meanwhile; the user only changed the status. Their title survives.
    const base = milestone({ title: 'Design\n' });
    const patch = milestonePatch(base, milestoneForm(base, { title: 'Design', status: 'in_progress' }));
    expect(patch).toEqual({ status: 'in_progress' });
  });

  it('after an add, is empty when the stored row holds the user’s fields (no follow-up update)', () => {
    // A first attempt: the row stored is what was sent.
    const fields = milestoneForm(milestone(), { title: 'Launch', description: 'Go live' });
    const created = milestone({ id: 'm9', title: 'Launch', description: 'Go live' });
    expect(milestonePatch(created, fields)).toEqual({});
  });

  it('after an add that returned the row an earlier attempt stored, carries the edits made since', () => {
    // The first attempt was stored but its answer was lost; the user then renamed it and set a
    // date before retrying. insertOnce returns the stored row (23505), so these go in as an update.
    const created = milestone({ id: 'm9', title: 'Launch', target_date: null, version: 1 });
    const fields = milestoneForm(created, { title: 'Launch day', target_date: '2027-02-01' });
    expect(milestonePatch(created, fields)).toEqual({ title: 'Launch day', target_date: '2027-02-01' });
  });
});

describe('deliverablePatch', () => {
  it('lets a project editor change every field the form has', () => {
    const base = deliverable();
    const local = deliverableForm(base, { title: 'Home', status: 'delivered', milestone_id: null, owner_id: 'u3', delivery_url: 'https://example.com' });
    expect(deliverablePatch(base, local, true)).toEqual({
      title: 'Home',
      status: 'delivered',
      milestone_id: null,
      owner_id: 'u3',
      delivery_url: 'https://example.com',
    });
  });

  it('never sends the milestone or the responsible member for the responsible member (not an editor)', () => {
    const base = deliverable({ owner_id: 'u1' });
    // Even when the form somehow differs (a stale value, a teammate's move), only work fields go.
    const local = deliverableForm(base, { status: 'internal_review', milestone_id: 'm2', owner_id: 'u3' });
    const patch = deliverablePatch(base, local, false);
    expect(patch).toEqual({ status: 'internal_review' });
    expect(patch).not.toHaveProperty('milestone_id');
    expect(patch).not.toHaveProperty('owner_id');
    expect(patch).not.toHaveProperty('archived_at');
  });

  it('after a conflict, the responsible member’s save keeps the editor’s move and reassignment', () => {
    // The member changed the status; an editor moved it to another milestone meanwhile.
    const base = deliverable({ owner_id: 'u1', milestone_id: 'm1' });
    const theirs = deliverable({ version: 2, milestone_id: 'm2', due_date: '2026-12-20' });
    const patch = deliverablePatch(base, deliverableForm(base, { status: 'ready_for_delivery' }), false);
    expect(patch).toEqual({ status: 'ready_for_delivery' });
    expect({ ...theirs, ...patch }).toMatchObject({ milestone_id: 'm2', due_date: '2026-12-20', status: 'ready_for_delivery' });
  });

  it('is empty when nothing was edited, for an editor and for the responsible member', () => {
    const base = deliverable();
    expect(deliverablePatch(base, deliverableForm(base), true)).toEqual({});
    expect(deliverablePatch(base, deliverableForm(base), false)).toEqual({});
  });

  it('after an add that returned the row an earlier attempt stored, carries the edits made since', () => {
    const created = deliverable({ id: 'd9', milestone_id: null, owner_id: null });
    const fields = deliverableForm(created, { milestone_id: 'm1', owner_id: 'u3', status: 'internal_review' });
    expect(deliverablePatch(created, fields, true)).toEqual({ milestone_id: 'm1', owner_id: 'u3', status: 'internal_review' });
    expect(deliverablePatch(created, deliverableForm(created), true)).toEqual({});
  });
});

describe('reassignsWithoutRight', () => {
  const base = deliverable({ milestone_id: 'm1', owner_id: 'u1' });

  it('stops a save that moves or reassigns the deliverable once the user may no longer do so', () => {
    // Lost the lead role while the dialog was open, after choosing another milestone or member.
    expect(reassignsWithoutRight(base, deliverableForm(base, { milestone_id: 'm2' }), false)).toBe(true);
    expect(reassignsWithoutRight(base, deliverableForm(base, { owner_id: 'u3' }), false)).toBe(true);
    expect(reassignsWithoutRight(base, deliverableForm(base, { milestone_id: null, status: 'delivered' }), false)).toBe(true);
  });

  it('lets the save go when only work fields changed, or when the user may still manage it', () => {
    expect(reassignsWithoutRight(base, deliverableForm(base, { status: 'delivered', title: 'Home' }), false)).toBe(false);
    expect(reassignsWithoutRight(base, deliverableForm(base, { milestone_id: 'm2', owner_id: 'u3' }), true)).toBe(false);
  });
});

describe('withPlanRow', () => {
  const links = [{ milestone_id: 'm1', task_id: 't1', workspace_id: 'ws', created_at: T0 }];

  it('puts the saved row in place of the listed copy, keeping the rest of the plan', () => {
    const other = milestone({ id: 'm2', title: 'Build' });
    const plan = { milestones: [milestone({ version: 1 }), other], taskLinks: links };
    const saved = milestone({ version: 2, title: 'Design system' });
    const next = withPlanRow(plan, 'milestones', saved);
    expect(next.milestones).toEqual([saved, other]);
    expect(next.taskLinks).toBe(links);
    // The cached plan is replaced, not changed in place.
    expect(plan.milestones[0]?.version).toBe(1);
  });

  it('adds a row the plan does not list yet (just added)', () => {
    const plan = { deliverables: [deliverable()], taskLinks: [], items: [] };
    const created = deliverable({ id: 'd2', title: 'Logo' });
    expect(withPlanRow(plan, 'deliverables', created).deliverables.map((d) => d.id)).toEqual(['d1', 'd2']);
  });

  it('keeps a newer copy a refetch already brought', () => {
    const newer = deliverable({ version: 3, title: 'Teammate’s title' });
    const plan = { deliverables: [newer], taskLinks: [], items: [] };
    expect(withPlanRow(plan, 'deliverables', deliverable({ version: 2 })).deliverables).toEqual([newer]);
  });
});

describe('latestRow', () => {
  it('picks the highest version, the first one on a tie, and skips missing copies', () => {
    const listed = deliverable({ version: 3 });
    const conflict = deliverable({ version: 4, archived_at: T0 });
    const saved = deliverable({ version: 2 });
    expect(latestRow(listed, conflict, saved)).toBe(conflict);
    expect(latestRow(listed, null, saved)).toBe(listed);
    // A save the list has not caught up with yet: the saved copy is newer.
    expect(latestRow(deliverable({ version: 1 }), null, saved)).toBe(saved);
    const same = deliverable({ version: 3, title: 'Other copy' });
    expect(latestRow(listed, same)).toBe(listed);
    expect(latestRow(undefined, null, undefined)).toBeUndefined();
  });

  it('turns a dialog opened on an active row read-only once the list shows it archived', () => {
    const opened = milestone({ version: 1 });
    const archived = milestone({ version: 2, archived_at: T0 });
    expect(latestRow(archived, null, opened)?.archived_at).toBe(T0);
  });
});

// ---------------------------------------------------------------------------------------------
// Task links
// ---------------------------------------------------------------------------------------------

describe('tasksOfProject', () => {
  it('keeps the ids of the project’s tasks, and is empty while the list is missing', () => {
    const tasks = [
      { id: 't1', project_id: 'p1' },
      { id: 't2', project_id: 'p2' },
      { id: 't3', project_id: null },
      { id: 't4', project_id: 'p1' },
    ];
    expect([...tasksOfProject(tasks, 'p1')].sort()).toEqual(['t1', 't4']);
    expect(tasksOfProject(undefined, 'p1').size).toBe(0);
  });
});

/** The requests setLinkedTasks makes from `current` and `wanted`. */
function requests(links: { current: string[]; wanted: string[] }): { add: string[]; remove: string[] } {
  const current = new Set(links.current);
  const wanted = new Set(links.wanted);
  return { add: [...wanted].filter((id) => !current.has(id)).sort(), remove: [...current].filter((id) => !wanted.has(id)).sort() };
}

describe('linkChanges', () => {
  const project = new Set(['t1', 't2', 't3', 't4']);

  it('diffs against what the dialog started from, not what is linked now', () => {
    // Opened with t1 and t2 linked; the user unticked t2 and ticked t3. Meanwhile a teammate
    // linked t4 and removed t1: the plan now says t2, t4. Neither of their changes is undone.
    const links = linkChanges(['t1', 't2'], ['t1', 't3'], project);
    expect(links.current.sort()).toEqual(['t1', 't2']);
    expect(requests(links)).toEqual({ add: ['t3'], remove: ['t2'] });
    expect(requests(links).remove).not.toContain('t4');
    expect(requests(links).add).not.toContain('t1');
  });

  it('makes no requests when the ticks were not changed', () => {
    expect(requests(linkChanges(['t1', 't2'], ['t2', 't1'], project))).toEqual({ add: [], remove: [] });
    expect(requests(linkChanges([], [], project))).toEqual({ add: [], remove: [] });
  });

  it('drops a newly ticked task that left the project meanwhile (the database refuses it, 22023)', () => {
    const moved = new Set(['t1', 't2']); // t3 moved to another project after it was ticked
    const links = linkChanges(['t1'], ['t1', 't2', 't3'], moved);
    expect(links.wanted.sort()).toEqual(['t1', 't2']);
    expect(requests(links)).toEqual({ add: ['t2'], remove: [] });
  });

  it('never re-sends a task linked from the start, even once it left the project', () => {
    // t1 was linked when the dialog opened and was then moved away (tasks_unlink_moved removed the
    // link): it is neither upserted (22023) nor deleted.
    const links = linkChanges(['t1', 't2'], ['t1', 't2'], new Set(['t2']));
    expect(requests(links)).toEqual({ add: [], remove: [] });
  });

  it('removes nothing just because the task list is missing or behind', () => {
    const links = linkChanges(['t1', 't2'], ['t1', 't2'], tasksOfProject(undefined, 'p1'));
    expect(requests(links)).toEqual({ add: [], remove: [] });
    // An untick still applies.
    expect(requests(linkChanges(['t1', 't2'], ['t1'], new Set()))).toEqual({ add: [], remove: ['t2'] });
  });

  it('dedupes the wanted ids', () => {
    expect(linkChanges([], ['t1', 't1'], project).wanted).toEqual(['t1']);
  });
});

describe('linkChanges after a link step that half-applied', () => {
  const project = new Set(['x', 'b', 'c']);
  const opened = { initial: ['x'], uncertain: [] };

  it('remembers every task a failed step tried to link or unlink', () => {
    // Opened with x linked; the user unticked x and ticked b.
    const first = linkChanges(opened.initial, ['b'], project, opened.uncertain);
    expect(requests(first)).toEqual({ add: ['b'], remove: ['x'] });
    // The upsert of b went through, then deleting x failed: either may have changed.
    const after = afterLinkStep(opened, first, false);
    expect(after.initial).toEqual(['x']);
    expect([...after.uncertain].sort()).toEqual(['b', 'x']);
  });

  it('unlinks both when the user then unticks b too', () => {
    const after = afterLinkStep(opened, linkChanges(opened.initial, ['b'], project), false);
    expect(requests(linkChanges(after.initial, [], project, after.uncertain))).toEqual({ add: [], remove: ['b', 'x'] });
    // Without the uncertain ids the diff from `initial` alone would leave b linked.
    expect(requests(linkChanges(after.initial, [], project))).toEqual({ add: [], remove: ['x'] });
  });

  it('links again an initially linked task the user re-ticks, since its delete may have gone through', () => {
    const after = afterLinkStep(opened, linkChanges(opened.initial, ['b'], project), false);
    // Re-ticked x, kept b: both upserted (a link that exists is ignored).
    expect(requests(linkChanges(after.initial, ['x', 'b'], project, after.uncertain))).toEqual({ add: ['b', 'x'], remove: [] });
    // Re-ticked x, unticked b.
    expect(requests(linkChanges(after.initial, ['x'], project, after.uncertain))).toEqual({ add: ['x'], remove: ['b'] });
  });

  it('diffs the tasks a failed step did not touch against what the dialog started from', () => {
    // Opened with x and c linked; only x and b were in the failed step. c is left as it was
    // (a teammate may have unlinked it) unless the user unticks it.
    const state = { initial: ['x', 'c'], uncertain: ['x', 'b'] };
    expect(requests(linkChanges(state.initial, ['c'], project, state.uncertain))).toEqual({ add: [], remove: ['b', 'x'] });
    expect(requests(linkChanges(state.initial, [], project, state.uncertain))).toEqual({ add: [], remove: ['b', 'c', 'x'] });
  });

  it('sends nothing for a ticked uncertain task the list no longer has in the project, and still applies an untick', () => {
    const state = { initial: ['x'], uncertain: ['x'] };
    expect(requests(linkChanges(state.initial, ['x'], new Set(), state.uncertain))).toEqual({ add: [], remove: [] });
    expect(requests(linkChanges(state.initial, [], new Set(), state.uncertain))).toEqual({ add: [], remove: ['x'] });
  });

  it('adds the tasks of each failed step to the uncertain ones, and starts over once a step goes through', () => {
    const failedOnce = { initial: ['x'], uncertain: ['b', 'x'] };
    const second = linkChanges(failedOnce.initial, ['x', 'b', 'c'], project, failedOnce.uncertain);
    const failedTwice = afterLinkStep(failedOnce, second, false);
    expect([...failedTwice.uncertain].sort()).toEqual(['b', 'c', 'x']);
    expect(failedTwice.initial).toEqual(['x']);
    // Done: what was wanted is what is linked, and nothing is uncertain any more.
    expect(afterLinkStep(failedTwice, second, true)).toEqual({ initial: second.wanted, uncertain: [] });
  });
});

// ---------------------------------------------------------------------------------------------
// Activity paging
// ---------------------------------------------------------------------------------------------

describe('activityPage', () => {
  const page = (n: number) => Array.from({ length: n }, (_, i) => i);

  it('loads the first page without a button', () => {
    expect(activityPage(undefined, undefined, 50, 1000)).toEqual({ events: undefined, waiting: false, more: false });
  });

  it('offers older events when a full page came back', () => {
    const first = page(50);
    expect(activityPage(first, first, 50, 1000)).toEqual({ events: first, waiting: false, more: true });
  });

  it('keeps the list and the button while the larger page loads (or failed to)', () => {
    // After "Show older" the limit is 100 and that query has no data yet.
    const kept = page(50);
    const result = activityPage(undefined, kept, 100, 1000);
    expect(result.events).toBe(kept);
    expect(result.waiting).toBe(true);
    expect(result.more).toBe(true);
  });

  it('drops the button once a short page arrives or the limit reaches the maximum', () => {
    const shorter = page(73);
    expect(activityPage(shorter, shorter, 100, 1000).more).toBe(false);
    const full = page(1000);
    expect(activityPage(full, full, 1000, 1000).more).toBe(false);
    expect(activityPage([], [], 50, 1000).more).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// The tab bar after a tab change
// ---------------------------------------------------------------------------------------------

describe('tabBarAboveView', () => {
  it('is true only when the tab bar starts above the scrolled area', () => {
    // The scrolling area starts 48px down (the phone top bar).
    expect(tabBarAboveView(-300, 48)).toBe(true);
    expect(tabBarAboveView(40, 48)).toBe(true);
    expect(tabBarAboveView(48, 48)).toBe(false);
    expect(tabBarAboveView(47.5, 48)).toBe(false); // rounding
    expect(tabBarAboveView(220, 0)).toBe(false); // in view
  });
});
