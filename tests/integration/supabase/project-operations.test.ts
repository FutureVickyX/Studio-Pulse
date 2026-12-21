/**
 * Project operations (Phase 4A, migration 15): milestones, deliverables and their checklists,
 * resource links, the project activity feed, client report snapshots and share links.
 *
 * Who may do what:
 * - Members of the workspace read everything here (except share-link token hashes).
 * - Project editors (owners, admins and the project's lead) plan milestones and deliverables.
 * - A deliverable's responsible member updates it and its checklist, but cannot reassign, move or
 *   archive it.
 * - Any member adds a resource link; its creator or a project editor changes or removes it.
 * - Nobody writes the activity feed, reports or links directly; anon reads a report only through
 *   a live share token.
 * - An archived project is read-only for all of the above, and a linked task cannot leave it. An
 *   archived milestone or deliverable is read-only, with its task links and checklist, until an
 *   editor restores it.
 */

import { createHash } from 'node:crypto';

import { beforeAll, describe, expect, it } from 'vitest';

import {
  PERMISSION_DENIED,
  RLS_VIOLATION,
  addMember,
  buildWorld,
  createProject,
  createTask,
  createWorkspace,
  entry,
  fails,
  newUser,
  ok,
  only,
  sync,
  useDatabase,
  visibleIds,
} from './fixtures';
import type { World } from './fixtures';
import type { TestUser, Who } from './harness';

const db = useDatabase();

// ---------------------------------------------------------------------------------------------
// Helpers (every write goes through the client path; `admin` only inspects or sets up time)
// ---------------------------------------------------------------------------------------------

function insertRow(who: Who, table: string, columns: Record<string, unknown>) {
  const names = Object.keys(columns);
  return db().query<{ id: string }>(
    who,
    `insert into public.${table} (${names.join(', ')})
     values (${names.map((_, index) => `$${index + 1}`).join(', ')}) returning *`,
    Object.values(columns),
  );
}

async function milestone(
  who: TestUser,
  ws: string,
  project: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  return only(ok(await insertRow(who, 'project_milestones', { workspace_id: ws, project_id: project, title: 'Milestone', ...extra }))).id;
}

async function deliverable(
  who: TestUser,
  ws: string,
  project: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  return only(ok(await insertRow(who, 'project_deliverables', { workspace_id: ws, project_id: project, title: 'Deliverable', ...extra }))).id;
}

async function resource(
  who: TestUser,
  ws: string,
  project: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  return only(
    ok(
      await insertRow(who, 'project_resources', {
        workspace_id: ws,
        project_id: project,
        title: 'Board',
        url: 'https://www.figma.com/design/abc/board',
        kind: 'figma',
        ...extra,
      }),
    ),
  ).id;
}

async function projectNote(
  who: TestUser,
  ws: string,
  project: string,
  visibility: 'private' | 'workspace',
  title: string,
  body: string,
): Promise<string> {
  return only(ok(await insertRow(who, 'notes', { workspace_id: ws, project_id: project, title, body, visibility }))).id;
}

function update(who: Who, table: string, id: string, assignment: string, params: unknown[] = []) {
  return db().affected(who, `update public.${table} set ${assignment} where id = $1`, [id, ...params]);
}

async function row<T extends Record<string, unknown>>(table: string, id: string, columns = '*'): Promise<T> {
  return only(await db().admin<T>(`select ${columns} from public.${table} where id = $1`, [id]));
}

async function activity(project: string): Promise<{ kind: string; subject_id: string | null; actor_id: string | null; payload: Record<string, unknown> }[]> {
  return db().admin(
    `select kind, subject_id, actor_id, payload from public.project_activity
      where project_id = $1 order by created_at, id`,
    [project],
  );
}

async function activityKinds(project: string): Promise<string[]> {
  return (await activity(project)).map((a) => a.kind);
}

async function clearActivity(project: string): Promise<void> {
  await db().admin(`delete from public.project_activity where project_id = $1`, [project]);
}

async function setLead(owner: TestUser, project: string, lead: TestUser): Promise<void> {
  expect(ok(await update(owner, 'projects', project, 'lead_id = $2', [lead.id]))).toBe(1);
}

async function setProjectStatus(who: TestUser, project: string, status: string): Promise<void> {
  expect(ok(await update(who, 'projects', project, 'status = $2::public.project_status', [status]))).toBe(1);
}

function preview(who: Who, project: string, options: unknown) {
  return db().query<{ r: Record<string, unknown> }>(who, `select public.preview_project_report($1, $2::jsonb) as r`, [
    project,
    JSON.stringify(options),
  ]);
}

/** A fresh report id per call unless the test repeats one (the client's idempotency key). */
function publish(who: Who, project: string, options: unknown, expected: unknown, reportId: string | null = crypto.randomUUID()) {
  return db().query<{ id: string }>(who, `select public.publish_project_report($1, $2::jsonb, $3::jsonb, $4) as id`, [
    project,
    JSON.stringify(options),
    expected === null ? null : JSON.stringify(expected),
    reportId,
  ]);
}

async function previewAndPublish(who: TestUser, project: string, options: unknown): Promise<string> {
  const snapshot = only(ok(await preview(who, project, options))).r;
  return only(ok(await publish(who, project, options, snapshot))).id;
}

function createLink(who: Who, report: string, expires = "now() + interval '7 days'") {
  return db().query<{ link_id: string; token: string; expires_at: Date }>(
    who,
    `select * from public.create_project_report_link($1, ${expires})`,
    [report],
  );
}

function readShared(who: Who, token: unknown) {
  return db().query<{ r: { report: Record<string, unknown>; publishedAt: string; expiresAt: string } | null }>(
    who,
    `select public.read_shared_project_report($1) as r`,
    [token],
  );
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** A project in workspace A led by carol (a plain member), so carol edits it as its lead. */
async function ledProject(w: World, name = 'Rebrand'): Promise<string> {
  const project = await createProject(db(), w.alice, w.wsA, name);
  await setLead(w.alice, project, w.carol);
  return project;
}

// ---------------------------------------------------------------------------------------------

describe('milestones', () => {
  let w: World;
  let project: string;

  beforeAll(async () => {
    w = await buildWorld(db());
    project = await ledProject(w);
  });

  it('owners, admins and the project lead create milestones; other members and outsiders cannot', async () => {
    for (const user of [w.alice, w.bob, w.carol]) {
      await milestone(user, w.wsA, project, { title: `By ${user.label}` });
    }
    for (const user of [w.dave, w.gina]) {
      fails(
        await insertRow(user, 'project_milestones', { workspace_id: w.wsA, project_id: project, title: 'x' }),
        '42501',
        RLS_VIOLATION,
      );
    }
    for (const user of [w.erin, w.frank, w.mallory]) {
      fails(
        await insertRow(user, 'project_milestones', { workspace_id: w.wsA, project_id: project, title: 'x' }),
        '42501',
        RLS_VIOLATION,
      );
    }
  });

  it('a milestone is created as its author only', async () => {
    fails(
      await insertRow(w.alice, 'project_milestones', {
        workspace_id: w.wsA,
        project_id: project,
        title: 'Forged',
        created_by: w.bob.id,
      }),
      '42501',
      RLS_VIOLATION,
    );
  });

  it('members of the workspace read milestones; other workspaces and outsiders see none', async () => {
    const id = await milestone(w.alice, w.wsA, project, { title: 'Visible' });
    for (const user of [w.alice, w.bob, w.carol, w.dave, w.gina]) {
      expect(await visibleIds(db(), user, 'project_milestones', 'id = $1', [id]), user.label).toEqual([id]);
    }
    for (const user of [w.erin, w.frank, w.mallory]) {
      expect(await visibleIds(db(), user, 'project_milestones'), user.label).toEqual([]);
    }
  });

  it("cannot be attached to another workspace's project, even by someone who leads both", async () => {
    // gina is an admin of B and becomes lead of a project in A.
    const projectA = await createProject(db(), w.alice, w.wsA, 'Cross');
    await setLead(w.alice, projectA, w.gina);
    fails(
      await insertRow(w.gina, 'project_milestones', { workspace_id: w.wsB, project_id: projectA, title: 'x' }),
      '23503',
    );
  });

  it('editors update; plain members, outsiders and other workspaces change nothing', async () => {
    const id = await milestone(w.alice, w.wsA, project, { title: 'Draft' });
    expect(ok(await update(w.carol, 'project_milestones', id, `title = 'By the lead'`))).toBe(1);
    for (const user of [w.dave, w.gina, w.erin, w.mallory]) {
      expect(ok(await update(user, 'project_milestones', id, `title = 'Hijacked'`)), user.label).toBe(0);
    }
    expect((await row<{ title: string }>('project_milestones', id)).title).toBe('By the lead');
  });

  it('a lead who is removed as lead stops editing', async () => {
    const other = await createProject(db(), w.alice, w.wsA, 'Lead swap');
    await setLead(w.alice, other, w.dave);
    const id = await milestone(w.dave, w.wsA, other);
    await setLead(w.alice, other, w.carol);
    expect(ok(await update(w.dave, 'project_milestones', id, `title = 'Late edit'`))).toBe(0);
  });

  it('completed_at follows the status, and a passed target date never completes a milestone', async () => {
    const id = await milestone(w.alice, w.wsA, project, { target_date: '2020-01-01' });
    let stored = await row<{ status: string; completed_at: Date | null }>('project_milestones', id, 'status::text, completed_at');
    expect(stored).toEqual({ status: 'planned', completed_at: null });

    expect(ok(await update(w.alice, 'project_milestones', id, `status = 'completed'`))).toBe(1);
    stored = await row('project_milestones', id, 'status::text, completed_at');
    expect(stored.status).toBe('completed');
    expect(stored.completed_at).toBeInstanceOf(Date);
    const completedAt = stored.completed_at;

    // An unrelated edit keeps the completion time.
    expect(ok(await update(w.alice, 'project_milestones', id, `title = 'Renamed'`))).toBe(1);
    expect((await row<{ completed_at: Date }>('project_milestones', id)).completed_at).toEqual(completedAt);

    expect(ok(await update(w.alice, 'project_milestones', id, `status = 'in_progress'`))).toBe(1);
    expect((await row<{ completed_at: Date | null }>('project_milestones', id)).completed_at).toBeNull();
  });

  it('clients cannot set completed_at, version or the project, and cannot delete milestones', async () => {
    const id = await milestone(w.alice, w.wsA, project);
    fails(await update(w.alice, 'project_milestones', id, `completed_at = now()`), '42501', PERMISSION_DENIED);
    fails(await update(w.alice, 'project_milestones', id, `version = 99`), '42501', PERMISSION_DENIED);
    fails(await update(w.alice, 'project_milestones', id, `project_id = project_id`), '42501', PERMISSION_DENIED);
    fails(
      await db().affected(w.alice, `delete from public.project_milestones where id = $1`, [id]),
      '42501',
      PERMISSION_DENIED,
    );
    fails(
      await insertRow(w.alice, 'project_milestones', {
        workspace_id: w.wsA,
        project_id: project,
        title: 'x',
        completed_at: new Date(),
      }),
      '42501',
      PERMISSION_DENIED,
    );
  });

  it('the responsible member must be an active member of the workspace', async () => {
    const id = await milestone(w.alice, w.wsA, project, { owner_id: w.dave.id });
    expect((await row<{ owner_id: string }>('project_milestones', id)).owner_id).toBe(w.dave.id);
    fails(await update(w.alice, 'project_milestones', id, 'owner_id = $2', [w.frank.id]), '42501');
    fails(
      await insertRow(w.alice, 'project_milestones', {
        workspace_id: w.wsA,
        project_id: project,
        title: 'x',
        owner_id: w.mallory.id,
      }),
      '42501',
    );
  });

  it('titles are trimmed and bounded', async () => {
    const id = await milestone(w.alice, w.wsA, project, { title: '  Spaced  ' });
    expect((await row<{ title: string }>('project_milestones', id)).title).toBe('Spaced');
    fails(
      await insertRow(w.alice, 'project_milestones', { workspace_id: w.wsA, project_id: project, title: '   ' }),
      '23514',
    );
    fails(
      await insertRow(w.alice, 'project_milestones', { workspace_id: w.wsA, project_id: project, title: 'x'.repeat(201) }),
      '23514',
    );
    fails(
      await insertRow(w.alice, 'project_milestones', {
        workspace_id: w.wsA,
        project_id: project,
        title: 'x',
        internal_notes: 'x'.repeat(4001),
      }),
      '23514',
    );
  });

  it('archive and restore by editors; every content edit bumps the version, a reorder does not', async () => {
    const id = await milestone(w.alice, w.wsA, project);
    expect((await row<{ version: number }>('project_milestones', id)).version).toBe(1);
    expect(ok(await update(w.alice, 'project_milestones', id, `description = 'More'`))).toBe(1);
    expect((await row<{ version: number }>('project_milestones', id)).version).toBe(2);
    expect(ok(await update(w.alice, 'project_milestones', id, `position = 7`))).toBe(1);
    expect((await row<{ version: number }>('project_milestones', id)).version).toBe(2);
    expect(ok(await update(w.carol, 'project_milestones', id, `archived_at = now()`))).toBe(1);
    expect((await row<{ version: number }>('project_milestones', id)).version).toBe(3);
    expect(ok(await update(w.dave, 'project_milestones', id, `archived_at = null`))).toBe(0);
    expect(ok(await update(w.carol, 'project_milestones', id, `archived_at = null`))).toBe(1);
  });

  it('an archived milestone is read-only until an editor restores it (22023)', async () => {
    const id = await milestone(w.alice, w.wsA, project, { title: 'Shelved' });
    ok(await update(w.carol, 'project_milestones', id, 'archived_at = now()'));
    for (const assignment of [`title = 'x'`, `status = 'completed'`, `target_date = '2027-01-01'`, 'position = 3', 'archived_at = now()']) {
      fails(await update(w.carol, 'project_milestones', id, assignment), '22023', /this milestone is archived; restore it/);
    }
    expect(await row('project_milestones', id, 'title, status::text, target_date')).toEqual({
      title: 'Shelved',
      status: 'planned',
      target_date: null,
    });
    expect(ok(await update(w.carol, 'project_milestones', id, 'archived_at = null'))).toBe(1);
    expect(ok(await update(w.carol, 'project_milestones', id, `title = 'Back'`))).toBe(1);
  });
});

describe('reordering milestones', () => {
  let w: World;
  let project: string;
  let ids: string[];

  beforeAll(async () => {
    w = await buildWorld(db());
    project = await ledProject(w);
    ids = [];
    for (const title of ['One', 'Two', 'Three']) ids.push(await milestone(w.alice, w.wsA, project, { title }));
    // An archived milestone is not part of the order.
    const archived = await milestone(w.alice, w.wsA, project, { title: 'Old' });
    ok(await update(w.alice, 'project_milestones', archived, 'archived_at = now()'));
  });

  async function order(): Promise<string[]> {
    return (
      await db().admin<{ title: string }>(
        `select title from public.project_milestones where project_id = $1 and archived_at is null
          order by position, created_at`,
        [project],
      )
    ).map((r) => r.title);
  }

  it('the lead reorders the active milestones', async () => {
    const [one, two, three] = ids as [string, string, string];
    ok(await db().query(w.carol, `select public.reorder_project_milestones($1, $2::uuid[])`, [project, [three, one, two]]));
    expect(await order()).toEqual(['Three', 'One', 'Two']);
  });

  it('a stale, partial, duplicated or foreign list is refused (40001)', async () => {
    const [one, two, three] = ids as [string, string, string];
    const other = await milestone(w.alice, w.wsA, await createProject(db(), w.alice, w.wsA, 'Other'));
    for (const list of [[one, two], [one, two, three, three], [one, two, other], [one, two, three, other], []]) {
      fails(
        await db().query(w.alice, `select public.reorder_project_milestones($1, $2::uuid[])`, [project, list]),
        '40001',
      );
    }
    expect(await order()).toEqual(['Three', 'One', 'Two']);
  });

  it('members and outsiders cannot reorder (42501); signed-out callers get 28000', async () => {
    for (const user of [w.dave, w.erin, w.mallory]) {
      fails(
        await db().query(user, `select public.reorder_project_milestones($1, $2::uuid[])`, [project, ids]),
        '42501',
      );
    }
    fails(
      await db().asClaims('authenticated', { role: 'authenticated' }, (s) =>
        s.query(`select public.reorder_project_milestones($1, $2::uuid[])`, [project, ids]),
      ),
      '28000',
    );
  });
});

describe('task links', () => {
  let w: World;
  let project: string;
  let otherProject: string;

  beforeAll(async () => {
    w = await buildWorld(db());
    project = await ledProject(w);
    otherProject = await createProject(db(), w.alice, w.wsA, 'Other');
  });

  it('editors link tasks of the same project only', async () => {
    const m = await milestone(w.alice, w.wsA, project);
    const task = await createTask(db(), w.alice, w.wsA, { projectId: project });
    const foreign = await createTask(db(), w.alice, w.wsA, { projectId: otherProject });
    const loose = await createTask(db(), w.alice, w.wsA);
    ok(await insertRow(w.carol, 'project_milestone_tasks', { workspace_id: w.wsA, milestone_id: m, task_id: task }));
    fails(
      await insertRow(w.carol, 'project_milestone_tasks', { workspace_id: w.wsA, milestone_id: m, task_id: foreign }),
      '22023',
    );
    fails(
      await insertRow(w.carol, 'project_milestone_tasks', { workspace_id: w.wsA, milestone_id: m, task_id: loose }),
      '22023',
    );
    const task2 = await createTask(db(), w.alice, w.wsA, { projectId: project });
    fails(
      await insertRow(w.dave, 'project_milestone_tasks', { workspace_id: w.wsA, milestone_id: m, task_id: task2 }),
      '42501',
      RLS_VIOLATION,
    );
    // Members read links; deleting needs an editor.
    expect(ok(await db().query(w.dave, `select task_id from public.project_milestone_tasks where milestone_id = $1`, [m]))).toEqual([
      { task_id: task },
    ]);
    expect(ok(await db().affected(w.dave, `delete from public.project_milestone_tasks where milestone_id = $1`, [m]))).toBe(0);
    expect(ok(await db().affected(w.carol, `delete from public.project_milestone_tasks where milestone_id = $1`, [m]))).toBe(1);
  });

  it("cannot link another workspace's task", async () => {
    const m = await milestone(w.alice, w.wsA, project);
    const projectB = await createProject(db(), w.erin, w.wsB, 'B');
    const taskB = await createTask(db(), w.erin, w.wsB, { projectId: projectB });
    // The composite key makes the pair impossible whichever workspace is claimed.
    for (const ws of [w.wsA, w.wsB]) {
      const outcome = await insertRow(w.alice, 'project_milestone_tasks', { workspace_id: ws, milestone_id: m, task_id: taskB });
      expect(outcome.ok).toBe(false);
    }
  });

  it('a task moved to another project leaves the old milestones and deliverables; a deleted task leaves too', async () => {
    const m = await milestone(w.alice, w.wsA, project);
    const d = await deliverable(w.alice, w.wsA, project);
    const task = await createTask(db(), w.alice, w.wsA, { projectId: project });
    ok(await insertRow(w.alice, 'project_milestone_tasks', { workspace_id: w.wsA, milestone_id: m, task_id: task }));
    ok(await insertRow(w.alice, 'project_deliverable_tasks', { workspace_id: w.wsA, deliverable_id: d, task_id: task }));
    expect(ok(await update(w.alice, 'tasks', task, 'project_id = $2', [otherProject]))).toBe(1);
    expect(await db().admin(`select 1 from public.project_milestone_tasks where task_id = $1`, [task])).toEqual([]);
    expect(await db().admin(`select 1 from public.project_deliverable_tasks where task_id = $1`, [task])).toEqual([]);

    const kept = await createTask(db(), w.alice, w.wsA, { projectId: project });
    ok(await insertRow(w.alice, 'project_milestone_tasks', { workspace_id: w.wsA, milestone_id: m, task_id: kept }));
    // An unrelated task edit keeps the link.
    expect(ok(await update(w.alice, 'tasks', kept, `title = 'Renamed'`))).toBe(1);
    expect(await db().admin(`select 1 from public.project_milestone_tasks where task_id = $1`, [kept])).toHaveLength(1);
    expect(ok(await db().affected(w.alice, `delete from public.tasks where id = $1`, [kept]))).toBe(1);
    expect(await db().admin(`select 1 from public.project_milestone_tasks where task_id = $1`, [kept])).toEqual([]);
  });

  it('the task links of an archived milestone or deliverable are read-only (22023)', async () => {
    const m = await milestone(w.alice, w.wsA, project);
    const d = await deliverable(w.alice, w.wsA, project);
    const linked = await createTask(db(), w.alice, w.wsA, { projectId: project });
    const spare = await createTask(db(), w.alice, w.wsA, { projectId: project });
    ok(await insertRow(w.alice, 'project_milestone_tasks', { workspace_id: w.wsA, milestone_id: m, task_id: linked }));
    ok(await insertRow(w.alice, 'project_deliverable_tasks', { workspace_id: w.wsA, deliverable_id: d, task_id: linked }));
    ok(await update(w.carol, 'project_milestones', m, 'archived_at = now()'));
    ok(await update(w.carol, 'project_deliverables', d, 'archived_at = now()'));
    fails(
      await insertRow(w.carol, 'project_milestone_tasks', { workspace_id: w.wsA, milestone_id: m, task_id: spare }),
      '22023',
      /this milestone is archived/,
    );
    fails(
      await db().affected(w.carol, `delete from public.project_milestone_tasks where milestone_id = $1`, [m]),
      '22023',
      /this milestone is archived/,
    );
    fails(
      await insertRow(w.carol, 'project_deliverable_tasks', { workspace_id: w.wsA, deliverable_id: d, task_id: spare }),
      '22023',
      /this deliverable is archived/,
    );
    fails(
      await db().affected(w.carol, `delete from public.project_deliverable_tasks where deliverable_id = $1`, [d]),
      '22023',
      /this deliverable is archived/,
    );
    expect(await db().admin(`select 1 from public.project_milestone_tasks where task_id = $1`, [linked])).toHaveLength(1);
    // A task moving between active projects still leaves them (tasks_unlink_moved writes at depth 2).
    expect(ok(await update(w.alice, 'tasks', linked, 'project_id = $2', [otherProject]))).toBe(1);
    expect(await db().admin(`select 1 from public.project_milestone_tasks where task_id = $1`, [linked])).toEqual([]);
    expect(await db().admin(`select 1 from public.project_deliverable_tasks where task_id = $1`, [linked])).toEqual([]);
  });
});

describe('tasks linked to an archived project', () => {
  let w: World;
  let project: string;
  let elsewhere: string;
  let linked: string;
  let moved: string;
  let deleted: string;

  beforeAll(async () => {
    w = await buildWorld(db());
    project = await ledProject(w);
    elsewhere = await createProject(db(), w.alice, w.wsA, 'Elsewhere');
    const m = await milestone(w.carol, w.wsA, project);
    const d = await deliverable(w.carol, w.wsA, project);
    // dave, a plain member, creates the tasks and so may move or delete them.
    linked = await createTask(db(), w.dave, w.wsA, { projectId: project });
    moved = await createTask(db(), w.dave, w.wsA, { projectId: project });
    deleted = await createTask(db(), w.dave, w.wsA, { projectId: project });
    ok(await insertRow(w.carol, 'project_milestone_tasks', { workspace_id: w.wsA, milestone_id: m, task_id: linked }));
    ok(await insertRow(w.carol, 'project_deliverable_tasks', { workspace_id: w.wsA, deliverable_id: d, task_id: linked }));
    await setProjectStatus(w.alice, project, 'archived');
  });

  async function linkCount(task: string): Promise<number> {
    return only(
      await db().admin<{ n: number }>(
        `select (select count(*) from public.project_milestone_tasks where task_id = $1)::int
              + (select count(*) from public.project_deliverable_tasks where task_id = $1)::int as n`,
        [task],
      ),
    ).n;
  }

  it('a linked task cannot be moved out or deleted while its project is archived (22023)', async () => {
    for (const user of [w.dave, w.alice]) {
      for (const attempt of [
        () => update(user, 'tasks', linked, 'project_id = $2', [elsewhere]),
        () => update(user, 'tasks', linked, 'project_id = null'),
        () => db().affected(user, `delete from public.tasks where id = $1`, [linked]),
      ]) {
        fails(await attempt(), '22023', /this project is archived; restore it/);
      }
    }
    expect(await linkCount(linked)).toBe(2);
    expect((await row<{ project_id: string }>('tasks', linked)).project_id).toBe(project);
    // Other edits, and naming the same project again, still work.
    expect(ok(await update(w.dave, 'tasks', linked, `title = 'Still here', project_id = $2`, [project]))).toBe(1);
    expect(await linkCount(linked)).toBe(2);
  });

  it('an unlinked task of an archived project still moves and deletes', async () => {
    expect(ok(await update(w.dave, 'tasks', moved, 'project_id = $2', [elsewhere]))).toBe(1);
    expect(ok(await db().affected(w.dave, `delete from public.tasks where id = $1`, [deleted]))).toBe(1);
  });

  it('once the project is restored, the task moves and leaves its links', async () => {
    await setProjectStatus(w.alice, project, 'active');
    expect(ok(await update(w.dave, 'tasks', linked, 'project_id = $2', [elsewhere]))).toBe(1);
    expect(await linkCount(linked)).toBe(0);
  });
});

describe('deliverables', () => {
  let w: World;
  let project: string;

  beforeAll(async () => {
    w = await buildWorld(db());
    project = await ledProject(w);
  });

  it('editors create deliverables; plain members and outsiders cannot', async () => {
    for (const user of [w.alice, w.bob, w.carol]) await deliverable(user, w.wsA, project);
    for (const user of [w.dave, w.erin, w.mallory]) {
      fails(
        await insertRow(user, 'project_deliverables', { workspace_id: w.wsA, project_id: project, title: 'x' }),
        '42501',
        RLS_VIOLATION,
      );
    }
  });

  it('the milestone must be an active milestone of the same project', async () => {
    const m = await milestone(w.alice, w.wsA, project);
    const other = await milestone(w.alice, w.wsA, await createProject(db(), w.alice, w.wsA, 'Other'));
    const archived = await milestone(w.alice, w.wsA, project);
    ok(await update(w.alice, 'project_milestones', archived, 'archived_at = now()'));
    const d = await deliverable(w.alice, w.wsA, project, { milestone_id: m });
    fails(await update(w.alice, 'project_deliverables', d, 'milestone_id = $2', [other]), '22023');
    fails(await update(w.alice, 'project_deliverables', d, 'milestone_id = $2', [archived]), '22023');
    fails(
      await insertRow(w.alice, 'project_deliverables', { workspace_id: w.wsA, project_id: project, title: 'x', milestone_id: other }),
      '22023',
    );
    // Archiving its milestone later keeps the deliverable where it is.
    ok(await update(w.alice, 'project_milestones', m, 'archived_at = now()'));
    expect(ok(await update(w.alice, 'project_deliverables', d, `title = 'Still here'`))).toBe(1);
  });

  it('the responsible member updates their deliverable but cannot reassign, move or archive it', async () => {
    const m1 = await milestone(w.alice, w.wsA, project);
    const m2 = await milestone(w.alice, w.wsA, project);
    const d = await deliverable(w.alice, w.wsA, project, { owner_id: w.dave.id, milestone_id: m1 });
    expect(
      ok(
        await update(
          w.dave,
          'project_deliverables',
          d,
          `status = 'internal_review', title = 'Hero v2', due_date = '2027-01-15', delivery_url = 'https://drive.google.com/file/d/x'`,
        ),
      ),
    ).toBe(1);
    fails(await update(w.dave, 'project_deliverables', d, 'owner_id = $2', [w.gina.id]), '42501');
    fails(await update(w.dave, 'project_deliverables', d, 'owner_id = null'), '42501');
    fails(await update(w.dave, 'project_deliverables', d, 'milestone_id = $2', [m2]), '42501');
    fails(await update(w.dave, 'project_deliverables', d, 'archived_at = now()'), '42501');
    // Someone else who is only a member changes nothing.
    expect(ok(await update(w.gina, 'project_deliverables', d, `title = 'Taken'`))).toBe(0);
    expect(ok(await update(w.erin, 'project_deliverables', d, `title = 'Taken'`))).toBe(0);
    // Editors may do all of it.
    expect(ok(await update(w.carol, 'project_deliverables', d, 'owner_id = $2, milestone_id = $3', [w.gina.id, m2]))).toBe(1);
    // dave is no longer responsible and stops editing; gina now edits.
    expect(ok(await update(w.dave, 'project_deliverables', d, `title = 'Late'`))).toBe(0);
    expect(ok(await update(w.gina, 'project_deliverables', d, `status = 'ready_for_delivery'`))).toBe(1);
    const stored = await row<{ title: string; status: string; owner_id: string }>(
      'project_deliverables',
      d,
      'title, status::text, owner_id',
    );
    expect(stored).toEqual({ title: 'Hero v2', status: 'ready_for_delivery', owner_id: w.gina.id });
  });

  it('a responsible member who leaves the workspace stops editing', async () => {
    const leaver = await newUser(db(), 'leaver');
    await addMember(db(), w.alice, w.wsA, leaver, 'member');
    const d = await deliverable(w.alice, w.wsA, project, { owner_id: leaver.id });
    ok(await db().query(w.alice, `select public.remove_member($1, $2)`, [w.wsA, leaver.id]));
    expect(ok(await update(leaver, 'project_deliverables', d, `title = 'After leaving'`))).toBe(0);
    fails(
      await insertRow(leaver, 'project_deliverable_items', { workspace_id: w.wsA, deliverable_id: d, title: 'x' }),
      '42501',
      RLS_VIOLATION,
    );
  });

  it('delivered_at follows the status; clients cannot set it, and nothing delivers on its due date', async () => {
    const d = await deliverable(w.alice, w.wsA, project, { due_date: '2020-01-01' });
    expect((await row<{ status: string; delivered_at: Date | null }>('project_deliverables', d, 'status::text, delivered_at'))).toEqual({
      status: 'planned',
      delivered_at: null,
    });
    fails(await update(w.alice, 'project_deliverables', d, 'delivered_at = now()'), '42501', PERMISSION_DENIED);
    ok(await update(w.alice, 'project_deliverables', d, `status = 'delivered'`));
    expect((await row<{ delivered_at: Date | null }>('project_deliverables', d)).delivered_at).toBeInstanceOf(Date);
    ok(await update(w.alice, 'project_deliverables', d, `status = 'internal_review'`));
    expect((await row<{ delivered_at: Date | null }>('project_deliverables', d)).delivered_at).toBeNull();
    fails(
      await db().affected(w.alice, `delete from public.project_deliverables where id = $1`, [d]),
      '42501',
      PERMISSION_DENIED,
    );
  });

  it('the delivery link must be a plain http(s) URL', async () => {
    const d = await deliverable(w.alice, w.wsA, project);
    for (const url of [
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'ftp://example.com/file',
      'https://user:secret@example.com/',
      'https://example.com@evil.test/',
      'https://exa mple.com/',
      'https://example.com/a b',
      'https://example.com/\u0007',
      'https://example.com\\@evil.test/',
      '//example.com/',
      'https://',
      `https://example.com/${'a'.repeat(2048)}`,
    ]) {
      fails(await update(w.alice, 'project_deliverables', d, 'delivery_url = $2', [url]), '23514');
    }
    ok(await update(w.alice, 'project_deliverables', d, 'delivery_url = $2', ['  https://example.com/files?id=1#v2  ']));
    expect((await row<{ delivery_url: string }>('project_deliverables', d)).delivery_url).toBe('https://example.com/files?id=1#v2');
    ok(await update(w.alice, 'project_deliverables', d, 'delivery_url = $2', ['   ']));
    expect((await row<{ delivery_url: string | null }>('project_deliverables', d)).delivery_url).toBeNull();
  });

  it('the checklist: editors and the responsible member add, tick and remove items; others cannot', async () => {
    const d = await deliverable(w.alice, w.wsA, project, { owner_id: w.dave.id });
    const item = only(
      ok(await insertRow(w.dave, 'project_deliverable_items', { workspace_id: w.wsA, deliverable_id: d, title: ' Export PNGs ' })),
    ).id;
    expect((await row<{ title: string }>('project_deliverable_items', item)).title).toBe('Export PNGs');
    ok(await insertRow(w.carol, 'project_deliverable_items', { workspace_id: w.wsA, deliverable_id: d, title: 'QA' }));
    fails(
      await insertRow(w.gina, 'project_deliverable_items', { workspace_id: w.wsA, deliverable_id: d, title: 'x' }),
      '42501',
      RLS_VIOLATION,
    );
    fails(
      await insertRow(w.erin, 'project_deliverable_items', { workspace_id: w.wsA, deliverable_id: d, title: 'x' }),
      '42501',
      RLS_VIOLATION,
    );
    expect(ok(await update(w.dave, 'project_deliverable_items', item, 'done = true'))).toBe(1);
    expect(ok(await update(w.gina, 'project_deliverable_items', item, 'done = false'))).toBe(0);
    expect(ok(await db().affected(w.gina, `delete from public.project_deliverable_items where id = $1`, [item]))).toBe(0);
    expect(await visibleIds(db(), w.gina, 'project_deliverable_items', 'deliverable_id = $1', [d])).toHaveLength(2);
    expect(await visibleIds(db(), w.erin, 'project_deliverable_items')).toEqual([]);
    expect(ok(await db().affected(w.dave, `delete from public.project_deliverable_items where id = $1`, [item]))).toBe(1);
  });

  it('an archived deliverable and its checklist are read-only until an editor restores it (22023)', async () => {
    const d = await deliverable(w.alice, w.wsA, project, { owner_id: w.dave.id });
    const item = only(ok(await insertRow(w.dave, 'project_deliverable_items', { workspace_id: w.wsA, deliverable_id: d, title: 'Item' }))).id;
    ok(await update(w.carol, 'project_deliverables', d, 'archived_at = now()'));
    for (const attempt of [
      () => update(w.carol, 'project_deliverables', d, `status = 'delivered'`),
      () => update(w.dave, 'project_deliverables', d, `status = 'in_progress'`),
      () => update(w.dave, 'project_deliverables', d, `title = 'x'`),
      () => update(w.alice, 'project_deliverables', d, 'archived_at = now()'),
      () => insertRow(w.dave, 'project_deliverable_items', { workspace_id: w.wsA, deliverable_id: d, title: 'x' }),
      () => update(w.dave, 'project_deliverable_items', item, 'done = true'),
      () => update(w.carol, 'project_deliverable_items', item, `title = 'x'`),
      () => db().affected(w.carol, `delete from public.project_deliverable_items where id = $1`, [item]),
    ]) {
      fails(await attempt(), '22023', /this deliverable is archived; restore it/);
    }
    expect(await row('project_deliverables', d, 'title, status::text')).toEqual({ title: 'Deliverable', status: 'planned' });
    expect(await row('project_deliverable_items', item, 'title, done')).toEqual({ title: 'Item', done: false });
    // The responsible member still cannot restore it; an editor can, and then it is editable again.
    fails(await update(w.dave, 'project_deliverables', d, 'archived_at = null'), '42501');
    expect(ok(await update(w.carol, 'project_deliverables', d, 'archived_at = null'))).toBe(1);
    expect(ok(await update(w.dave, 'project_deliverable_items', item, 'done = true'))).toBe(1);
    expect(ok(await update(w.dave, 'project_deliverables', d, `status = 'in_progress'`))).toBe(1);
  });
});

describe('resources', () => {
  let w: World;
  let project: string;

  beforeAll(async () => {
    w = await buildWorld(db());
    project = await ledProject(w);
  });

  it('any member adds a link as themselves; outsiders and other workspaces cannot', async () => {
    const id = await resource(w.dave, w.wsA, project);
    expect((await row<{ created_by: string }>('project_resources', id)).created_by).toBe(w.dave.id);
    fails(
      await insertRow(w.dave, 'project_resources', {
        workspace_id: w.wsA,
        project_id: project,
        title: 'x',
        url: 'https://example.com',
        created_by: w.alice.id,
      }),
      '42501',
      RLS_VIOLATION,
    );
    for (const user of [w.erin, w.mallory]) {
      fails(
        await insertRow(user, 'project_resources', { workspace_id: w.wsA, project_id: project, title: 'x', url: 'https://example.com' }),
        '42501',
        RLS_VIOLATION,
      );
    }
    // frank may add links in B, but not to A's project.
    fails(
      await insertRow(w.frank, 'project_resources', { workspace_id: w.wsB, project_id: project, title: 'x', url: 'https://example.com' }),
      '23503',
    );
  });

  it('members of the workspace see links; other workspaces and outsiders do not', async () => {
    const id = await resource(w.gina, w.wsA, project, { title: 'Shared' });
    for (const user of [w.alice, w.dave, w.carol]) {
      expect(await visibleIds(db(), user, 'project_resources', 'id = $1', [id]), user.label).toEqual([id]);
    }
    for (const user of [w.erin, w.frank, w.mallory]) {
      expect(await visibleIds(db(), user, 'project_resources'), user.label).toEqual([]);
    }
    // gina is an admin in B; that role gives her nothing in A beyond membership.
    expect(ok(await update(w.gina, 'project_resources', await resource(w.dave, w.wsA, project), `title = 'x'`))).toBe(0);
  });

  it('the creator or a project editor edits and removes a link; other members cannot', async () => {
    const id = await resource(w.dave, w.wsA, project);
    expect(ok(await update(w.dave, 'project_resources', id, `title = 'Mine'`))).toBe(1);
    expect(ok(await update(w.gina, 'project_resources', id, `title = 'Theirs'`))).toBe(0);
    expect(ok(await update(w.carol, 'project_resources', id, `description = 'Checked by the lead'`))).toBe(1);
    expect(ok(await db().affected(w.gina, `delete from public.project_resources where id = $1`, [id]))).toBe(0);
    fails(await update(w.dave, 'project_resources', id, 'created_by = $2', [w.gina.id]), '42501', PERMISSION_DENIED);
    fails(await update(w.dave, 'project_resources', id, 'project_id = project_id'), '42501', PERMISSION_DENIED);
    expect(ok(await db().affected(w.bob, `delete from public.project_resources where id = $1`, [id]))).toBe(1);
  });

  it('only plain http(s) links are stored, trimmed; script, data and credential URLs are refused', async () => {
    for (const url of [
      'javascript:alert(document.cookie)',
      ' javascript:alert(1)',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'blob:https://example.com/uuid',
      'https://admin:hunter2@figma.com/file',
      'https://figma.com\nevil',
      'mailto:someone@example.test',
      '',
    ]) {
      fails(
        await insertRow(w.dave, 'project_resources', { workspace_id: w.wsA, project_id: project, title: 'x', url }),
        '23514',
      );
    }
    const id = await resource(w.dave, w.wsA, project, { url: '  https://github.com/org/repo/pull/1  ', kind: 'github' });
    expect((await row<{ url: string }>('project_resources', id)).url).toBe('https://github.com/org/repo/pull/1');
  });
});

describe('archived projects are read-only', () => {
  let w: World;
  let project: string;
  let m: string;
  let d: string;
  let item: string;
  let res: string;
  let task: string;

  beforeAll(async () => {
    w = await buildWorld(db());
    project = await ledProject(w);
    m = await milestone(w.alice, w.wsA, project, { owner_id: w.dave.id });
    d = await deliverable(w.alice, w.wsA, project, { owner_id: w.dave.id, milestone_id: m });
    item = only(ok(await insertRow(w.dave, 'project_deliverable_items', { workspace_id: w.wsA, deliverable_id: d, title: 'Item' }))).id;
    res = await resource(w.dave, w.wsA, project);
    task = await createTask(db(), w.alice, w.wsA, { projectId: project });
    ok(await insertRow(w.alice, 'project_milestone_tasks', { workspace_id: w.wsA, milestone_id: m, task_id: task }));
    ok(await insertRow(w.alice, 'project_deliverable_tasks', { workspace_id: w.wsA, deliverable_id: d, task_id: task }));
    await setProjectStatus(w.alice, project, 'archived');
  });

  it('refuses every planning write with 22023', async () => {
    const attempts = [
      insertRow(w.alice, 'project_milestones', { workspace_id: w.wsA, project_id: project, title: 'x' }),
      update(w.alice, 'project_milestones', m, `title = 'x'`),
      update(w.alice, 'project_milestones', m, `archived_at = now()`),
      db().query(w.alice, `select public.reorder_project_milestones($1, $2::uuid[])`, [project, [m]]),
      insertRow(w.alice, 'project_deliverables', { workspace_id: w.wsA, project_id: project, title: 'x' }),
      update(w.dave, 'project_deliverables', d, `status = 'delivered'`),
      insertRow(w.dave, 'project_deliverable_items', { workspace_id: w.wsA, deliverable_id: d, title: 'x' }),
      update(w.dave, 'project_deliverable_items', item, 'done = true'),
      db().affected(w.dave, `delete from public.project_deliverable_items where id = $1`, [item]),
      insertRow(w.dave, 'project_resources', { workspace_id: w.wsA, project_id: project, title: 'x', url: 'https://example.com' }),
      update(w.dave, 'project_resources', res, `title = 'x'`),
      db().affected(w.dave, `delete from public.project_resources where id = $1`, [res]),
      db().affected(w.alice, `delete from public.project_milestone_tasks where milestone_id = $1`, [m]),
      db().affected(w.alice, `delete from public.project_deliverable_tasks where deliverable_id = $1`, [d]),
    ];
    for (const [index, attempt] of attempts.entries()) {
      const error = fails(await attempt, '22023');
      expect(error.message, String(index)).toMatch(/archived/);
    }
    const task2 = await createTask(db(), w.alice, w.wsA, { projectId: project });
    fails(await insertRow(w.alice, 'project_milestone_tasks', { workspace_id: w.wsA, milestone_id: m, task_id: task2 }), '22023');
  });

  it('members still read everything', async () => {
    expect(await visibleIds(db(), w.gina, 'project_milestones', 'project_id = $1', [project])).toEqual([m]);
    expect(await visibleIds(db(), w.gina, 'project_deliverables', 'project_id = $1', [project])).toEqual([d]);
    expect(await visibleIds(db(), w.gina, 'project_deliverable_items', 'deliverable_id = $1', [d])).toEqual([item]);
    expect(await visibleIds(db(), w.gina, 'project_resources', 'project_id = $1', [project])).toEqual([res]);
  });

  it('removing a responsible member or deleting their account still works (foreign-key actions)', async () => {
    await db().deleteUser(w.dave);
    expect((await row<{ owner_id: string | null }>('project_milestones', m)).owner_id).toBeNull();
    expect((await row<{ owner_id: string | null }>('project_deliverables', d)).owner_id).toBeNull();
    expect((await row<{ created_by: string | null }>('project_resources', res)).created_by).toBeNull();
  });

  it('restoring the project makes it editable again', async () => {
    await setProjectStatus(w.alice, project, 'active');
    expect(ok(await update(w.alice, 'project_milestones', m, `title = 'Back'`))).toBe(1);
    expect(ok(await update(w.alice, 'project_deliverable_items', item, 'done = true'))).toBe(1);
  });
});

describe('project activity', () => {
  let w: World;
  let project: string;

  beforeAll(async () => {
    w = await buildWorld(db());
    project = await ledProject(w);
  });

  it('records milestone creation, status, schedule, archive and restore, as the acting user', async () => {
    await clearActivity(project);
    const m = await milestone(w.carol, w.wsA, project, { title: 'Discovery' });
    ok(await update(w.carol, 'project_milestones', m, `status = 'in_progress'`));
    ok(await update(w.carol, 'project_milestones', m, `target_date = '2027-02-01'`));
    ok(await update(w.carol, 'project_milestones', m, `archived_at = now()`));
    ok(await update(w.carol, 'project_milestones', m, `archived_at = null`));
    const rows = await activity(project);
    expect(rows.map((r) => r.kind)).toEqual([
      'milestone_created',
      'milestone_status_changed',
      'milestone_rescheduled',
      'milestone_archived',
      'milestone_restored',
    ]);
    for (const r of rows) {
      expect(r.subject_id).toBe(m);
      expect(r.actor_id).toBe(w.carol.id);
      expect(r.payload.title).toBe('Discovery');
    }
    expect(rows[1]?.payload).toEqual({ title: 'Discovery', from: 'planned', to: 'in_progress' });
    expect(rows[2]?.payload).toEqual({ title: 'Discovery', from: null, to: '2027-02-01' });
  });

  it('records deliverable creation, status, schedule, archive and restore', async () => {
    await clearActivity(project);
    const d = await deliverable(w.alice, w.wsA, project, { title: 'Logo', owner_id: w.dave.id });
    ok(await update(w.dave, 'project_deliverables', d, `status = 'delivered'`));
    ok(await update(w.dave, 'project_deliverables', d, `due_date = '2027-03-01'`));
    ok(await update(w.alice, 'project_deliverables', d, `archived_at = now()`));
    ok(await update(w.alice, 'project_deliverables', d, `archived_at = null`));
    expect(await activityKinds(project)).toEqual([
      'deliverable_created',
      'deliverable_status_changed',
      'deliverable_rescheduled',
      'deliverable_archived',
      'deliverable_restored',
    ]);
    expect((await activity(project))[1]?.actor_id).toBe(w.dave.id);
  });

  it('records resources added and removed, completed tasks and project status changes', async () => {
    await clearActivity(project);
    const r = await resource(w.gina, w.wsA, project, { title: 'Repo', kind: 'github', url: 'https://github.com/o/r' });
    ok(await db().affected(w.gina, `delete from public.project_resources where id = $1`, [r]));
    const task = await createTask(db(), w.alice, w.wsA, { projectId: project, title: 'Ship it' });
    ok(await update(w.alice, 'tasks', task, `status = 'done'`));
    // Done again (no change) and a task without a project record nothing.
    ok(await update(w.alice, 'tasks', task, `title = 'Shipped'`));
    const loose = await createTask(db(), w.alice, w.wsA, { title: 'Loose' });
    ok(await update(w.alice, 'tasks', loose, `status = 'done'`));
    await setProjectStatus(w.alice, project, 'on_hold');
    const rows = await activity(project);
    expect(rows.map((x) => x.kind)).toEqual(['resource_added', 'resource_removed', 'task_completed', 'project_status_changed']);
    expect(rows[0]?.payload).toEqual({ title: 'Repo', kind: 'github' });
    expect(rows[2]?.payload).toEqual({ title: 'Ship it' });
    expect(rows[3]?.payload).toEqual({ title: 'Rebrand', from: 'active', to: 'on_hold' });
    await setProjectStatus(w.alice, project, 'active');
  });

  it('text edits, reorders, task links and checklist changes record nothing', async () => {
    const m = await milestone(w.alice, w.wsA, project);
    const d = await deliverable(w.alice, w.wsA, project);
    const task = await createTask(db(), w.alice, w.wsA, { projectId: project });
    const r = await resource(w.alice, w.wsA, project);
    await clearActivity(project);
    ok(await update(w.alice, 'project_milestones', m, `title = 'New', description = 'd', internal_notes = 'n', owner_id = $2`, [w.dave.id]));
    ok(await db().query(w.alice, `select public.reorder_project_milestones($1, array(select id from public.project_milestones where project_id = $1 and archived_at is null order by id))`, [project]));
    ok(await update(w.alice, 'project_deliverables', d, `title = 'New', description = 'd', delivery_url = 'https://example.com'`));
    ok(await insertRow(w.alice, 'project_milestone_tasks', { workspace_id: w.wsA, milestone_id: m, task_id: task }));
    ok(await insertRow(w.alice, 'project_deliverable_tasks', { workspace_id: w.wsA, deliverable_id: d, task_id: task }));
    const item = only(ok(await insertRow(w.alice, 'project_deliverable_items', { workspace_id: w.wsA, deliverable_id: d, title: 'x' }))).id;
    ok(await update(w.alice, 'project_deliverable_items', item, 'done = true'));
    ok(await update(w.alice, 'project_resources', r, `title = 'Renamed', description = 'x'`));
    ok(await update(w.alice, 'tasks', task, `title = 'Edited', status = 'in_progress'`));
    expect(await activityKinds(project)).toEqual([]);
  });

  it('payloads carry short titles only: no internal notes, descriptions or time', async () => {
    const m = await milestone(w.alice, w.wsA, project, { internal_notes: 'SECRET-NOTE', description: 'SECRET-DESC' });
    ok(await update(w.alice, 'project_milestones', m, `status = 'completed'`));
    for (const r of await activity(project)) {
      const keys = Object.keys(r.payload);
      for (const key of keys) expect(['title', 'from', 'to', 'kind', 'expiresAt']).toContain(key);
      expect(JSON.stringify(r.payload)).not.toMatch(/SECRET/);
    }
  });

  it('members read the feed; other workspaces and outsiders do not; nobody writes it directly', async () => {
    const rows = ok(await db().query<{ id: string }>(w.gina, `select id from public.project_activity where project_id = $1`, [project]));
    expect(rows.length).toBeGreaterThan(0);
    for (const user of [w.erin, w.frank, w.mallory]) {
      expect(await visibleIds(db(), user, 'project_activity'), user.label).toEqual([]);
    }
    fails(
      await insertRow(w.alice, 'project_activity', { workspace_id: w.wsA, project_id: project, kind: 'task_completed' }),
      '42501',
      PERMISSION_DENIED,
    );
    fails(await db().affected(w.alice, `update public.project_activity set kind = kind`), '42501', PERMISSION_DENIED);
    fails(await db().affected(w.alice, `delete from public.project_activity`), '42501', PERMISSION_DENIED);
    fails(
      await db().query(w.alice, `select private.record_project_activity($1, $2, 'task_completed', null, '{}')`, [w.wsA, project]),
      '42501',
      PERMISSION_DENIED,
    );
  });
});

describe('client reports', () => {
  let w: World;
  let project: string;
  let done: string;
  let next: string;
  let shipped: string;
  let pending: string;
  let sharedNote: string;
  let privateNote: string;
  let options: Record<string, unknown>;

  beforeAll(async () => {
    w = await buildWorld(db());
    project = await ledProject(w, 'Client site');
    ok(await update(w.alice, 'projects', project, `start_date = '2026-11-01', due_date = '2027-01-31'`));
    done = await milestone(w.carol, w.wsA, project, {
      title: 'Discovery',
      description: 'Workshops and research',
      internal_notes: 'INTERNAL-MILESTONE-NOTE budget is tight',
      target_date: '2026-11-15',
      owner_id: w.dave.id,
    });
    ok(await update(w.carol, 'project_milestones', done, `status = 'completed'`));
    next = await milestone(w.carol, w.wsA, project, { title: 'Design', target_date: '2026-12-20', status: 'in_progress' });
    shipped = await deliverable(w.carol, w.wsA, project, { title: 'Sitemap', milestone_id: done, owner_id: w.dave.id });
    ok(await update(w.carol, 'project_deliverables', shipped, `status = 'delivered'`));
    pending = await deliverable(w.carol, w.wsA, project, {
      title: 'Homepage',
      milestone_id: next,
      due_date: '2026-12-18',
      description: 'D'.repeat(1500),
      status: 'internal_review',
    });
    ok(await insertRow(w.carol, 'project_deliverable_items', { workspace_id: w.wsA, deliverable_id: pending, title: 'CHECKLIST-ITEM' }));
    sharedNote = await projectNote(w.carol, w.wsA, project, 'workspace', 'Weekly update', 'We finished discovery.');
    privateNote = await projectNote(w.carol, w.wsA, project, 'private', 'Mine', 'PRIVATE-NOTE-BODY');
    const task = await createTask(db(), w.carol, w.wsA, { projectId: project, title: 'TASK-TITLE' });
    ok(await db().query(w.dave, `insert into public.task_comments (workspace_id, task_id, body) values ($1, $2, 'COMMENT-BODY')`, [w.wsA, task]));
    ok(await sync(db(), w.carol, w.wsA, [entry({ projectId: project, applicationName: 'TRACKED-APP' })]));
    options = {
      title: 'December update',
      message: 'Hello from the studio',
      milestoneIds: [done, next],
      deliverableIds: [shipped, pending],
      noteIds: [sharedNote],
      timeZone: 'Europe/Paris',
    };
  });

  it('the preview holds exactly the selected, client-safe content', async () => {
    const snapshot = only(ok(await preview(w.carol, project, options))).r;
    const today = only(await db().admin<{ d: string }>(`select (now() at time zone 'Europe/Paris')::date::text as d`)).d;
    expect(snapshot).toEqual({
      formatVersion: 1,
      title: 'December update',
      project: { name: 'Client site', status: 'active', startDate: '2026-11-01', dueDate: '2027-01-31' },
      message: 'Hello from the studio',
      milestones: {
        completed: [{ title: 'Discovery', targetDate: '2026-11-15', completedOn: today }],
        upcoming: [{ title: 'Design', targetDate: '2026-12-20', status: 'in_progress' }],
      },
      deliverables: {
        completed: [{ title: 'Sitemap', milestone: 'Discovery', deliveredOn: today }],
        pending: [{ title: 'Homepage', milestone: 'Design', status: 'internal_review', dueDate: '2026-12-18' }],
      },
      notes: [{ title: 'Weekly update', body: 'We finished discovery.' }],
    });
  });

  it('never includes internal notes, private notes, comments, checklists, tasks, people or time', async () => {
    const snapshot = only(ok(await preview(w.carol, project, { ...options, includeDescriptions: true }))).r;
    const text = JSON.stringify(snapshot);
    for (const secret of [
      'INTERNAL-MILESTONE-NOTE',
      'PRIVATE-NOTE-BODY',
      'COMMENT-BODY',
      'CHECKLIST-ITEM',
      'TASK-TITLE',
      'TRACKED-APP',
      w.dave.id,
      w.carol.id,
      'Dave',
      'Carol',
      '@example.test',
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    // Descriptions only on request, clipped.
    const milestones = snapshot.milestones as { completed: { description?: string }[] };
    expect(milestones.completed[0]?.description).toBe('Workshops and research');
    const deliverables = snapshot.deliverables as { pending: { description?: string }[] };
    expect(deliverables.pending[0]?.description).toHaveLength(1000);
    expect(deliverables.pending[0]?.description?.endsWith('…')).toBe(true);
  });

  it('refuses private notes, other projects, archived records, unknown options and bad input (22023)', async () => {
    const otherProject = await createProject(db(), w.alice, w.wsA, 'Other');
    const foreignMilestone = await milestone(w.alice, w.wsA, otherProject);
    const archived = await milestone(w.carol, w.wsA, project, { title: 'Dropped' });
    ok(await update(w.carol, 'project_milestones', archived, 'archived_at = now()'));
    const otherNote = await projectNote(w.alice, w.wsA, otherProject, 'workspace', 'x', 'x');
    for (const bad of [
      { ...options, noteIds: [privateNote] },
      { ...options, noteIds: [otherNote] },
      { ...options, milestoneIds: [foreignMilestone] },
      { ...options, milestoneIds: [archived] },
      { ...options, deliverableIds: [done] },
      { ...options, includeInternalNotes: true },
      { ...options, title: '   ' },
      { ...options, title: 'x'.repeat(201) },
      { ...options, message: 'x'.repeat(4001) },
      { ...options, milestoneIds: 'all' },
      { ...options, milestoneIds: [1] },
      { ...options, milestoneIds: ['not-a-uuid'] },
      { ...options, includeDescriptions: 'yes' },
      { ...options, timeZone: 'Mars/Olympus' },
      { ...options, timeZone: "UTC'; select 1; --" },
      [],
    ]) {
      fails(await preview(w.carol, project, bad), '22023');
    }
    fails(await preview(w.carol, project, { ...options, noteIds: Array.from({ length: 11 }, () => crypto.randomUUID()) }), '54000');
    // A list's length is checked before it is read: an oversized list is refused whatever it holds.
    const many = Array.from({ length: 201 }, () => crypto.randomUUID());
    fails(await preview(w.carol, project, { ...options, milestoneIds: many }), '54000', /too many items selected/);
    fails(await preview(w.carol, project, { ...options, deliverableIds: many }), '54000', /too many items selected/);
    fails(await preview(w.carol, project, { ...options, deliverableIds: Array.from({ length: 201 }, () => 'x') }), '54000');
    fails(await preview(w.carol, project, { ...options, milestoneIds: many.slice(0, 200) }), '22023');
  });

  it("an archived milestone's title never reaches the report through a selected deliverable", async () => {
    const shelved = await milestone(w.carol, w.wsA, project, { title: 'SHELVED-MILESTONE' });
    const early = await deliverable(w.carol, w.wsA, project, { title: 'Moodboard', milestone_id: shelved });
    const late = await deliverable(w.carol, w.wsA, project, { title: 'Style guide', milestone_id: shelved });
    ok(await update(w.carol, 'project_deliverables', early, `status = 'delivered'`));
    ok(await update(w.carol, 'project_milestones', shelved, 'archived_at = now()'));
    const snapshot = only(ok(await preview(w.carol, project, { title: 'Update', deliverableIds: [early, late] }))).r;
    expect(snapshot.deliverables).toEqual({
      completed: [{ title: 'Moodboard', deliveredOn: expect.any(String) }],
      pending: [{ title: 'Style guide', status: 'planned' }],
    });
    expect(JSON.stringify(snapshot)).not.toContain('SHELVED-MILESTONE');
  });

  it('only project editors preview or publish (42501); signed-out callers get 28000', async () => {
    for (const user of [w.dave, w.gina, w.erin, w.mallory]) {
      fails(await preview(user, project, options), '42501');
      fails(await publish(user, project, options, {}), '42501');
    }
    fails(
      await db().asClaims('authenticated', { role: 'authenticated' }, (s) =>
        s.query(`select public.preview_project_report($1, $2::jsonb)`, [project, JSON.stringify(options)]),
      ),
      '28000',
    );
  });

  it('publishes exactly the previewed snapshot and records it', async () => {
    const snapshot = only(ok(await preview(w.carol, project, options))).r;
    const id = only(ok(await publish(w.carol, project, options, snapshot))).id;
    const stored = await row<{ title: string; snapshot: unknown; created_by: string; project_id: string; workspace_id: string }>(
      'project_reports',
      id,
    );
    expect(stored).toMatchObject({ title: 'December update', snapshot, created_by: w.carol.id, project_id: project, workspace_id: w.wsA });
    const last = (await activity(project)).at(-1);
    expect(last).toMatchObject({ kind: 'report_published', subject_id: id, actor_id: w.carol.id, payload: { title: 'December update' } });
  });

  it('refuses to publish when the project changed after the preview (40001), storing nothing', async () => {
    const snapshot = only(ok(await preview(w.carol, project, options))).r;
    const before = await db().admin(`select id from public.project_reports where project_id = $1`, [project]);
    ok(await update(w.carol, 'project_milestones', next, `title = 'Design and build'`));
    fails(await publish(w.carol, project, options, snapshot), '40001');
    fails(await publish(w.carol, project, options, null), '40001');
    // A tampered snapshot is refused too: the stored copy is always rebuilt server-side.
    const tampered = { ...snapshot, message: 'Invoice attached' };
    fails(await publish(w.carol, project, options, tampered), '40001');
    expect(await db().admin(`select id from public.project_reports where project_id = $1`, [project])).toEqual(before);
  });

  it('a repeat with the same report id returns that report without publishing or recording it again', async () => {
    const opts = { title: 'Retried', milestoneIds: [next] };
    const snapshot = only(ok(await preview(w.carol, project, opts))).r;
    const reportId = crypto.randomUUID();
    expect(only(ok(await publish(w.carol, project, opts, snapshot, reportId))).id).toBe(reportId);
    // The response was lost and the project changed meanwhile: the repeat neither rebuilds nor fails.
    ok(await update(w.carol, 'project_milestones', next, `title = 'Changed meanwhile'`));
    expect(only(ok(await publish(w.carol, project, opts, snapshot, reportId))).id).toBe(reportId);
    expect(await db().admin(`select 1 from public.project_reports where id = $1`, [reportId])).toHaveLength(1);
    expect((await row<{ snapshot: unknown }>('project_reports', reportId)).snapshot).toEqual(snapshot);
    const published = (await activity(project)).filter((a) => a.kind === 'report_published' && a.subject_id === reportId);
    expect(published).toHaveLength(1);
    // The id belongs to its publisher and project: another editor, or another project, is refused.
    const fresh = only(ok(await preview(w.alice, project, opts))).r;
    fails(await publish(w.alice, project, opts, fresh, reportId), '22023', /this report id is already used/);
    const elsewhere = await ledProject(w, 'Elsewhere');
    const other = only(ok(await preview(w.carol, elsewhere, { title: 'Other' }))).r;
    fails(await publish(w.carol, elsewhere, { title: 'Other' }, other, reportId), '22023', /this report id is already used/);
    expect(await db().admin(`select 1 from public.project_reports where project_id = $1`, [elsewhere])).toEqual([]);
    // An id is required; checked after who may publish.
    fails(await publish(w.carol, project, opts, fresh, null), '22023', /a report id is required/);
    fails(await publish(w.dave, project, opts, fresh, null), '42501');
  });

  it('approved reports are immutable and only members read them', async () => {
    const id = await previewAndPublish(w.alice, project, { title: 'Frozen', milestoneIds: [next] });
    fails(await update(w.alice, 'project_reports', id, `title = 'Changed'`), '42501', PERMISSION_DENIED);
    fails(await db().affected(w.alice, `delete from public.project_reports where id = $1`, [id]), '42501', PERMISSION_DENIED);
    fails(
      await insertRow(w.alice, 'project_reports', { workspace_id: w.wsA, project_id: project, title: 'Forged', snapshot: '{}' }),
      '42501',
      PERMISSION_DENIED,
    );
    // Later changes to the project do not touch the approved copy.
    ok(await update(w.carol, 'project_milestones', next, `title = 'Renamed again'`));
    expect(JSON.stringify((await row<{ snapshot: unknown }>('project_reports', id)).snapshot)).not.toContain('Renamed again');
    expect(await visibleIds(db(), w.gina, 'project_reports', 'id = $1', [id])).toEqual([id]);
    for (const user of [w.erin, w.frank, w.mallory]) {
      expect(await visibleIds(db(), user, 'project_reports'), user.label).toEqual([]);
    }
  });
});

describe('share links', () => {
  let w: World;
  let project: string;
  let report: string;

  beforeAll(async () => {
    w = await buildWorld(db());
    project = await ledProject(w, 'Shared site');
    const m = await milestone(w.carol, w.wsA, project, { title: 'Launch', internal_notes: 'INTERNAL' });
    report = await previewAndPublish(w.carol, project, { title: 'For the client', milestoneIds: [m] });
  });

  it('a link returns a random token once and stores only its hash', async () => {
    const link = only(ok(await createLink(w.carol, report)));
    expect(link.token).toMatch(/^[0-9a-f]{64}$/);
    const stored = await row<{ token_hash: string; created_by: string; view_count: number }>('project_report_links', link.link_id);
    expect(stored.token_hash).toBe(sha256(link.token));
    expect(stored.token_hash).not.toBe(link.token);
    expect(stored.created_by).toBe(w.carol.id);
    const second = only(ok(await createLink(w.carol, report)));
    expect(second.token).not.toBe(link.token);
    // Clients never read the hash, and the activity feed never holds the token.
    fails(await db().query(w.alice, `select token_hash from public.project_report_links`), '42501', PERMISSION_DENIED);
    expect(ok(await db().query(w.gina, `select id from public.project_report_links where report_id = $1`, [report]))).toHaveLength(2);
    expect(JSON.stringify(await activity(project))).not.toContain(link.token);
    expect(JSON.stringify(await activity(project))).not.toContain(stored.token_hash);
    expect(await activityKinds(project)).toContain('report_link_created');
  });

  it('anon reads the approved snapshot, and nothing else, through a live token', async () => {
    const link = only(ok(await createLink(w.carol, report)));
    const result = only(ok(await readShared('anon', link.token))).r;
    const stored = await row<{ snapshot: unknown }>('project_reports', report);
    expect(result?.report).toEqual(stored.snapshot);
    expect(Object.keys(result ?? {}).sort()).toEqual(['expiresAt', 'publishedAt', 'report']);
    expect(JSON.stringify(result)).not.toContain('INTERNAL');
    expect(JSON.stringify(result)).not.toContain(w.carol.id);
    // Signed-in users of any workspace read it the same way (it is the link that grants access).
    expect(only(ok(await readShared(w.mallory, link.token))).r?.report).toEqual(stored.snapshot);
    const after = await row<{ view_count: number; last_viewed_at: Date | null }>('project_report_links', link.link_id);
    expect(after.view_count).toBe(2);
    expect(after.last_viewed_at).toBeInstanceOf(Date);
    // The hash itself is not a token.
    const hash = (await row<{ token_hash: string }>('project_report_links', link.link_id)).token_hash;
    expect(only(ok(await readShared('anon', hash))).r).toBeNull();
    expect(only(ok(await readShared('anon', link.token.toUpperCase()))).r).toBeNull();
  });

  it('a revoked link stops working at once; revoking twice is harmless', async () => {
    const link = only(ok(await createLink(w.carol, report)));
    expect(only(ok(await readShared('anon', link.token))).r).not.toBeNull();
    ok(await db().query(w.carol, `select public.revoke_project_report_link($1)`, [link.link_id]));
    expect(only(ok(await readShared('anon', link.token))).r).toBeNull();
    ok(await db().query(w.alice, `select public.revoke_project_report_link($1)`, [link.link_id]));
    const stored = await row<{ revoked_by: string; revoked_at: Date }>('project_report_links', link.link_id);
    expect(stored.revoked_by).toBe(w.carol.id);
    expect((await activityKinds(project)).filter((k) => k === 'report_link_revoked')).toHaveLength(1);
  });

  it('an expired link returns nothing', async () => {
    const link = only(ok(await createLink(w.carol, report)));
    await db().admin(
      `update public.project_report_links set created_at = now() - interval '2 days', expires_at = now() - interval '1 second'
        where id = $1`,
      [link.link_id],
    );
    expect(only(ok(await readShared('anon', link.token))).r).toBeNull();
    expect((await row<{ view_count: number }>('project_report_links', link.link_id)).view_count).toBe(0);
  });

  it('the view count stops at its maximum instead of breaking the link', async () => {
    const link = only(ok(await createLink(w.carol, report)));
    await db().admin(`update public.project_report_links set view_count = 2147483647 where id = $1`, [link.link_id]);
    expect(only(ok(await readShared('anon', link.token))).r).not.toBeNull();
    expect((await row<{ view_count: number }>('project_report_links', link.link_id)).view_count).toBe(2147483647);
  });

  it('expiry is required and at most 90 days away; a client clock up to a day ahead is clamped', async () => {
    for (const expires of ['null', 'now()', "now() + interval '1 minute'", "now() - interval '1 day'", "now() + interval '92 days'"]) {
      fails(await createLink(w.carol, report, expires), '22023');
    }
    ok(await createLink(w.carol, report, "now() + interval '90 days'"));
    const skewed = only(ok(await createLink(w.carol, report, "now() + interval '90 days 12 hours'")));
    const stored = only(
      await db().admin<{ expires_at: Date; clamped: boolean; within: boolean; logged: boolean }>(
        `select l.expires_at,
                l.expires_at = l.created_at + interval '90 days' as clamped,
                l.expires_at <= now() + interval '90 days 1 second' as within,
                (select (a.payload ->> 'expiresAt')::timestamptz = l.expires_at from public.project_activity a
                  where a.subject_id = l.id and a.kind = 'report_link_created') as logged
           from public.project_report_links l where l.id = $1`,
        [skewed.link_id],
      ),
    );
    expect(stored).toMatchObject({ clamped: true, within: true, logged: true });
    expect(skewed.expires_at.getTime()).toBe(stored.expires_at.getTime());
  });

  it('only project editors create or revoke links; outsiders learn nothing (P0002)', async () => {
    const link = only(ok(await createLink(w.alice, report)));
    for (const user of [w.dave, w.gina]) {
      fails(await createLink(user, report), '42501');
      fails(await db().query(user, `select public.revoke_project_report_link($1)`, [link.link_id]), '42501');
    }
    for (const user of [w.erin, w.frank, w.mallory]) {
      fails(await createLink(user, report), 'P0002');
      fails(await db().query(user, `select public.revoke_project_report_link($1)`, [link.link_id]), 'P0002');
    }
    fails(await createLink(w.alice, crypto.randomUUID()), 'P0002');
    for (const call of [
      `select * from public.create_project_report_link($1, now() + interval '1 day')`,
      `select public.revoke_project_report_link($1)`,
    ]) {
      fails(await db().query('anon', call, [report]), '42501', PERMISSION_DENIED);
    }
    expect(only(ok(await readShared('anon', link.token))).r).not.toBeNull();
  });

  it('caps a report at 10 active links (54000)', async () => {
    const fresh = await previewAndPublish(w.alice, project, { title: 'Many links' });
    const links = [];
    for (let i = 0; i < 10; i += 1) links.push(only(ok(await createLink(w.alice, fresh))));
    fails(await createLink(w.alice, fresh), '54000');
    ok(await db().query(w.alice, `select public.revoke_project_report_link($1)`, [links[0]?.link_id]));
    ok(await createLink(w.alice, fresh));
  });

  it('nobody writes links directly', async () => {
    fails(
      await insertRow(w.alice, 'project_report_links', {
        workspace_id: w.wsA,
        report_id: report,
        token_hash: sha256('chosen'),
        expires_at: new Date(Date.now() + 86_400_000),
      }),
      '42501',
      PERMISSION_DENIED,
    );
    fails(await db().affected(w.alice, `update public.project_report_links set revoked_at = null`), '42501', PERMISSION_DENIED);
    fails(await db().affected(w.alice, `delete from public.project_report_links`), '42501', PERMISSION_DENIED);
  });
});

describe('deleting projects and workspaces', () => {
  it('a project with planning records or reports must be archived instead (23503); an empty one deletes', async () => {
    const w = await buildWorld(db());
    const empty = await createProject(db(), w.alice, w.wsA, 'Empty');
    expect(ok(await db().affected(w.alice, `delete from public.projects where id = $1`, [empty]))).toBe(1);
    for (const add of [
      (p: string) => milestone(w.alice, w.wsA, p),
      (p: string) => deliverable(w.alice, w.wsA, p),
      (p: string) => resource(w.alice, w.wsA, p),
      (p: string) => previewAndPublish(w.alice, p, { title: 'Report' }),
    ]) {
      const p = await createProject(db(), w.alice, w.wsA, 'Planned');
      await add(p);
      fails(
        await db().affected(w.alice, `delete from public.projects where id = $1`, [p]),
        '23503',
        /milestones, deliverables, resources or client reports/,
      );
    }
    // Phase 2B's guard and message are unchanged.
    const withTask = await createProject(db(), w.alice, w.wsA, 'Tasks');
    await createTask(db(), w.alice, w.wsA, { projectId: withTask });
    fails(await db().affected(w.alice, `delete from public.projects where id = $1`, [withTask]), '23503', /tasks, notes or tracked time/);
  });

  it('deleting a workspace removes everything, archived projects and live links included', async () => {
    const owner = await newUser(db(), 'closer');
    const member = await newUser(db(), 'helper');
    const ws = await createWorkspace(db(), owner, 'Closing studio');
    await addMember(db(), owner, ws, member, 'member');
    const p = await createProject(db(), owner, ws, 'Last project');
    const m = await milestone(owner, ws, p, { owner_id: member.id });
    const d = await deliverable(owner, ws, p, { milestone_id: m, owner_id: member.id });
    ok(await insertRow(member, 'project_deliverable_items', { workspace_id: ws, deliverable_id: d, title: 'x' }));
    const task = await createTask(db(), owner, ws, { projectId: p });
    ok(await insertRow(owner, 'project_milestone_tasks', { workspace_id: ws, milestone_id: m, task_id: task }));
    ok(await insertRow(owner, 'project_deliverable_tasks', { workspace_id: ws, deliverable_id: d, task_id: task }));
    await resource(member, ws, p);
    const report = await previewAndPublish(owner, p, { title: 'Final', milestoneIds: [m] });
    const link = only(ok(await createLink(owner, report)));
    // Archived records and a linked task of an archived project still go with the workspace.
    ok(await update(owner, 'project_milestones', m, 'archived_at = now()'));
    ok(await update(owner, 'project_deliverables', d, 'archived_at = now()'));
    await setProjectStatus(owner, p, 'archived');

    expect(ok(await db().affected(owner, `delete from public.workspaces where id = $1`, [ws]))).toBe(1);
    for (const table of [
      'project_milestones',
      'project_milestone_tasks',
      'project_deliverables',
      'project_deliverable_tasks',
      'project_deliverable_items',
      'project_resources',
      'project_activity',
      'project_reports',
      'project_report_links',
    ]) {
      expect(await db().admin(`select 1 from public.${table} where workspace_id = $1`, [ws]), table).toEqual([]);
    }
    expect(await db().admin(`select 1 from public.tasks where id = $1`, [task])).toEqual([]);
    expect(only(ok(await readShared('anon', link.token))).r).toBeNull();
  });
});
