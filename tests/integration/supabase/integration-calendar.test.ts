/**
 * Phase 4B: Google Calendar and Figma. Real worker, real SQL. `FakeGoogle` follows Google's
 * documented rules for event IDs (allowed characters, 409 for one that was ever used), so a
 * duplicate or a lost event would show here. Still mocked: nothing is sent to Google or Figma.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { integrationHarness } from '../support/integrations';
import type { IntegrationHarness } from '../support/integrations';
import { buildWorld, createProject, createTask, fails, ok, only, useDatabase } from './fixtures';
import type { World } from './fixtures';
import type { TestUser } from './harness';

const db = useDatabase();
let w: World;
let h: IntegrationHarness;
let project: string;

beforeEach(async () => {
  await db().admin('delete from public.integration_connections');
  w = await buildWorld(db());
  h = await integrationHarness(db);
  project = await createProject(db(), w.alice, w.wsA, 'Rebrand');
});

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
async function choose(user: TestUser, settings: { tasks?: string; milestones?: boolean; projects?: string[] | null } = {}) {
  ok(await db().affected(
    user,
    `insert into public.calendar_sync_settings (workspace_id, tasks, milestones, project_ids) values ($1, $2, $3, $4)
     on conflict (workspace_id, user_id) do update set tasks = excluded.tasks, milestones = excluded.milestones, project_ids = excluded.project_ids`,
    [w.wsA, settings.tasks ?? 'mine', settings.milestones ?? false, settings.projects ?? null],
  ));
}
async function dated(title: string, due: string | null, fields: { assignee?: TestUser | null; project?: string | null } = {}) {
  const id = await createTask(db(), w.alice, w.wsA, { title, projectId: fields.project === undefined ? project : fields.project, assigneeId: (fields.assignee === undefined ? w.carol : fields.assignee)?.id ?? null });
  ok(await db().affected(w.alice, 'update public.tasks set due_date = $2 where id = $1', [id, due]));
  return id;
}
const set = (sql: string, ...params: unknown[]) => db().affected(w.alice, sql, params).then(ok);
/** The next scheduled run, without waiting for it to be due. */
async function run() {
  await db().admin('update private.calendar_syncs set next_run_at = now()');
  return (await h.run()).calendar;
}
const titles = () => h.google.events().map((event) => event.summary).sort();

describe('what is in the calendar', () => {
  it('nothing is sent before the member chose what to send', async () => {
    await dated('Mine', day(3));
    await h.connect(w.carol, w.wsA, 'google_calendar');
    expect(await run()).toEqual({ written: 0, removed: 0, refused: 0, failed: 0 });
    expect(h.google.calendars.size).toBe(0);
  });

  it('their open tasks with a date, as all-day events in a calendar of their own', async () => {
    const id = await dated('Logo sheet', '2027-03-28');
    await dated('No date', null);
    await dated('For Dave', day(3), { assignee: w.dave });
    await dated('Long ago', day(-60));
    const done = await dated('Finished', day(3));
    await set(`update public.tasks set status = 'done' where id = $1`, done);
    await h.connect(w.carol, w.wsA, 'google_calendar');
    await choose(w.carol);
    expect(await run()).toEqual({ written: 1, removed: 0, refused: 0, failed: 0 });
    expect([...h.google.names.values()]).toMatchObject([{ summary: 'Studio Pulse – Studio A' }]);
    // A date, not a moment: the same day wherever the member is, also when the clocks change.
    expect(only(h.google.events())).toMatchObject({
      id: `spt${id.replace(/-/g, '')}g0`,
      summary: 'Logo sheet',
      start: { date: '2027-03-28' },
      end: { date: '2027-03-29' },
      transparency: 'transparent',
    });
    expect(JSON.stringify(h.google.events())).not.toMatch(/dateTime|attendees|@/);
  });

  it('everyone’s tasks, milestones or chosen projects, when the member picks those', async () => {
    const other = await createProject(db(), w.alice, w.wsA, 'Other');
    await dated('Dave’s', day(3), { assignee: w.dave });
    await dated('Loose', day(3), { assignee: null, project: null });
    await dated('Elsewhere', day(3), { project: other });
    ok(await db().query(w.alice, `insert into public.project_milestones (workspace_id, project_id, title, target_date) values ($1, $2, 'First draft', $3)`, [w.wsA, project, day(5)]));
    await h.connect(w.carol, w.wsA, 'google_calendar');
    await choose(w.carol, { tasks: 'all', milestones: true });
    await run();
    expect(titles()).toEqual(['Dave’s', 'Elsewhere', 'Loose', 'Milestone: First draft'].sort());
    await choose(w.carol, { tasks: 'all', milestones: false, projects: [other] });
    await run();
    expect(titles()).toEqual(['Elsewhere']);
    await choose(w.carol, { tasks: 'none' });
    await run();
    expect(titles()).toEqual([]);
  });

  it('a project’s name can’t put a link of its own in the event', async () => {
    const named = await createProject(db(), w.alice, w.wsA, '<a href="https://evil.example">Rebrand</a> & more');
    await dated('Logo sheet', day(3), { project: named });
    await h.connect(w.carol, w.wsA, 'google_calendar');
    await choose(w.carol);
    await run();
    const { description } = only(h.google.events()) as { description: string };
    expect(description).toContain('&lt;a href="https://evil.example"&gt;Rebrand&lt;/a&gt; &amp; more');
    expect(description).not.toMatch(/<a/);
  });

  it('nothing for a date a calendar can’t hold, whoever set it, and the rest goes on', async () => {
    await h.connect(w.carol, w.wsA, 'google_calendar');
    await choose(w.carol, { tasks: 'all' });
    const moved = await dated('Moved', day(3));
    const done = await dated('Finished', day(3));
    await run();
    // The web form refuses these; the API doesn't.
    const own = await dated('Far away', null, { assignee: w.dave });
    ok(await db().affected(w.dave, 'update public.tasks set due_date = $2::date where id = $1', [own, '20266-01-01']));
    for (const due of ['0026-01-01', '9999-12-31', 'infinity', '-infinity']) await dated(`Due ${due}`, due);
    await set('update public.tasks set due_date = $2::date where id = $1', moved, '20266-01-01');
    await set(`update public.tasks set status = 'done' where id = $1`, done);
    await dated('Later', day(5));
    expect(await run()).toEqual({ written: 1, removed: 2, refused: 0, failed: 0 });
    expect(titles()).toEqual(['Later']);
  });

  it('never another workspace’s, even by naming its project', async () => {
    const foreign = await createProject(db(), w.erin, w.wsB, 'Secret');
    const id = await createTask(db(), w.erin, w.wsB, { title: 'Secret task', projectId: foreign });
    ok(await db().affected(w.erin, 'update public.tasks set due_date = $2 where id = $1', [id, day(2)]));
    await h.connect(w.carol, w.wsA, 'google_calendar');
    await choose(w.carol, { tasks: 'all', milestones: true, projects: [foreign] });
    await run();
    expect(h.google.events()).toEqual([]);
  });
});

describe('changes', () => {
  beforeEach(async () => {
    await h.connect(w.carol, w.wsA, 'google_calendar');
    await choose(w.carol, { tasks: 'all' });
  });

  it('a new date, title or project updates the same event; an unchanged one is left alone', async () => {
    const id = await dated('Logo sheet', day(3));
    await run();
    const before = only(h.google.events()).id;
    await set(`update public.tasks set due_date = $2, title = 'Logo sheets' where id = $1`, id, day(9));
    expect(await run()).toMatchObject({ written: 1 });
    expect(only(h.google.events())).toMatchObject({ id: before, summary: 'Logo sheets', start: { date: day(9) } });
    const requests = h.providers.to('/calendar/v3').length;
    await set(`update public.tasks set priority = 'high' where id = $1`, id);
    expect(await run()).toMatchObject({ written: 0 });
    expect(h.providers.to('/calendar/v3')).toHaveLength(requests);
  });

  it.each([
    ['done', `update public.tasks set status = 'done' where id = $1`],
    ['without a date', 'update public.tasks set due_date = null where id = $1'],
    ['deleted', 'delete from public.tasks where id = $1'],
  ])('a task that is %s leaves the calendar', async (_name, sql) => {
    const id = await dated('Logo sheet', day(3));
    await run();
    await set(sql, id);
    expect(await run()).toMatchObject({ removed: 1 });
    expect(h.google.events()).toEqual([]);
    expect(await run()).toMatchObject({ written: 0, removed: 0 });
  });

  it('a finished task that is opened again comes back, once', async () => {
    const id = await dated('Logo sheet', day(3));
    for (let i = 0; i < 3; i += 1) {
      await run();
      expect(titles()).toEqual(['Logo sheet']);
      await set(`update public.tasks set status = 'done' where id = $1`, id);
      await run();
      expect(titles()).toEqual([]);
      await set(`update public.tasks set status = 'todo' where id = $1`, id);
    }
  });

  it('a past task stays while it is open', async () => {
    const id = await dated('Logo sheet', day(1));
    await run();
    await set('update public.tasks set due_date = $2 where id = $1', id, day(-40));
    await run();
    expect(only(h.google.events())).toMatchObject({ start: { date: day(-40) } });
  });
});

describe('no duplicates', () => {
  beforeEach(async () => {
    await h.connect(w.carol, w.wsA, 'google_calendar');
    await choose(w.carol, { tasks: 'all' });
  });

  it('when Google added an event but its answer was lost', async () => {
    await dated('Logo sheet', day(3));
    let lost = 0;
    h.providers.on((call) => {
      if (call.method !== 'POST' || !call.url.pathname.endsWith('/events') || lost > 0) return undefined;
      lost += 1;
      h.google.handle(call);
      return new Error('connection reset');
    });
    expect(await run()).toMatchObject({ failed: 1 });
    expect(h.google.events()).toHaveLength(1);
    expect(await run()).toMatchObject({ written: 1, failed: 0 });
    expect(h.google.events()).toHaveLength(1);
  });

  it('when this side couldn’t record what it had written', async () => {
    const id = await dated('Logo sheet', day(3));
    await run();
    await db().admin('delete from private.calendar_links where source_id = $1', [id]);
    await run();
    expect(h.google.events()).toHaveLength(1);
  });

  it('or an empty calendar, when it couldn’t be made and nothing is wanted any more', async () => {
    const id = await dated('Logo sheet', day(3));
    let off = true;
    h.providers.on((call) => (off && call.url.pathname.endsWith('/calendars') ? { status: 503, json: {} } : undefined));
    expect(await run()).toMatchObject({ failed: 1 });
    await set(`update public.tasks set status = 'done' where id = $1`, id);
    off = false;
    expect(await run()).toEqual({ written: 0, removed: 0, refused: 0, failed: 0 });
    expect(h.google.calendars.size).toBe(0);
    await set(`update public.tasks set status = 'todo' where id = $1`, id);
    await run();
    expect(titles()).toEqual(['Logo sheet']);
  });

  /** Google does what it is asked, once, and the answer never arrives. */
  function loseAnswer(method: string) {
    let lost = false;
    h.providers.on((call) => {
      if (lost || call.method !== method || !call.url.pathname.includes('/events')) return undefined;
      lost = true;
      h.google.handle(call);
      return new Error('connection reset');
    });
  }

  it('or leftovers, when the answer was lost and the task was finished meanwhile', async () => {
    const id = await dated('Logo sheet', day(3));
    loseAnswer('POST');
    expect(await run()).toMatchObject({ failed: 1 });
    expect(titles()).toEqual(['Logo sheet']);
    await set(`update public.tasks set status = 'done' where id = $1`, id);
    expect(await run()).toMatchObject({ removed: 1, failed: 0 });
    expect(titles()).toEqual([]);
  });

  it('or gaps, when an event was removed, the answer was lost, and the task was opened again', async () => {
    const id = await dated('Logo sheet', day(3));
    await run();
    await set(`update public.tasks set status = 'done' where id = $1`, id);
    loseAnswer('DELETE');
    expect(await run()).toMatchObject({ failed: 1 });
    expect(titles()).toEqual([]);
    await set(`update public.tasks set status = 'todo' where id = $1`, id);
    await run();
    expect(titles()).toEqual(['Logo sheet']);
  });

  it('or an old title, when a change was lost and then taken back', async () => {
    const id = await dated('Logo sheet', day(3));
    await run();
    await set(`update public.tasks set title = 'Wrong' where id = $1`, id);
    loseAnswer('PUT');
    expect(await run()).toMatchObject({ failed: 1 });
    expect(titles()).toEqual(['Wrong']);
    await set(`update public.tasks set title = 'Logo sheet' where id = $1`, id);
    await run();
    expect(titles()).toEqual(['Logo sheet']);
  });

  it('when two runs overlap', async () => {
    await dated('Logo sheet', day(3));
    await db().admin('update private.calendar_syncs set next_run_at = now()');
    await Promise.all([h.run(), h.run()]);
    expect(h.google.calendars.size).toBe(1);
    expect(h.google.events()).toHaveLength(1);
  });

  it('when more than one batch is due', async () => {
    await db().admin(`insert into public.tasks (workspace_id, title, due_date, created_by) select $1, 'Task ' || n, current_date + 1, $2 from generate_series(1, 120) n`, [w.wsA, w.alice.id]);
    expect(await run()).toEqual({ written: 120, removed: 0, refused: 0, failed: 0 });
    expect(h.google.events()).toHaveLength(120);
    expect(await run()).toMatchObject({ written: 0 });
  });
});

describe('changes made in Google', () => {
  beforeEach(async () => {
    await h.connect(w.carol, w.wsA, 'google_calendar');
    await choose(w.carol, { tasks: 'all' });
  });

  it('an event deleted there comes back when the task changes, under a new ID', async () => {
    const id = await dated('Logo sheet', day(3));
    await run();
    h.google.deleteEvent(only(h.google.events()));
    await run();
    expect(h.google.events()).toEqual([]);
    await set('update public.tasks set due_date = $2 where id = $1', id, day(4));
    await run();
    expect(only(h.google.events())).toMatchObject({ id: `spt${id.replace(/-/g, '')}g1`, start: { date: day(4) } });
  });

  it('a calendar deleted there is made again with everything in it', async () => {
    await dated('One', day(3));
    await dated('Two', day(4));
    await run();
    h.google.calendars.clear();
    await dated('Three', day(5));
    await run();
    expect(h.google.calendars.size).toBe(1);
    expect(titles()).toEqual(['One', 'Three', 'Two']);
  });
});

describe('when Google refuses', () => {
  beforeEach(async () => {
    await h.connect(w.carol, w.wsA, 'google_calendar');
    await choose(w.carol, { tasks: 'all' });
    await dated('Logo sheet', day(3));
  });

  it('waits after a rate limit, and continues', async () => {
    h.google.next = [{ status: 429, headers: { 'Retry-After': '900' }, json: { error: { code: 429 } } }];
    expect(await run()).toMatchObject({ failed: 1 });
    const row = only(await db().admin<{ s: number; last_error: string }>('select round(extract(epoch from next_run_at - now()))::int as s, last_error from private.calendar_syncs'));
    expect(row.s).toBeGreaterThan(880);
    expect(await run()).toMatchObject({ written: 1, failed: 0 });
  });

  it('asks to reconnect when access was withdrawn, and carries on in the same calendar afterwards', async () => {
    await run();
    h.google.accessToken = 'changed';
    h.google.refreshToken = 'changed-too';
    await dated('Later', day(4));
    expect(await run()).toMatchObject({ failed: 1 });
    expect(ok(await db().query(w.carol, 'select status from public.integration_connections'))).toEqual([{ status: 'needs_reconnect' }]);
    await h.connect(w.carol, w.wsA, 'google_calendar');
    await run();
    expect(h.google.calendars.size).toBe(1);
    expect(titles()).toEqual(['Later', 'Logo sheet']);
  });

  it('one event Google won’t take doesn’t hold up the others, now or later', async () => {
    const id = await dated('Refused', day(4));
    h.providers.on((call) => (call.fields.summary === 'Refused' ? { status: 400, json: { error: { code: 400 } } } : undefined));
    const asked = () => h.providers.calls.filter((call) => call.fields.summary === 'Refused').length;
    expect(await run()).toEqual({ written: 1, removed: 0, refused: 1, failed: 0 });
    expect(asked()).toBe(1);
    // Not asked again while it is the same, and the calendar keeps its normal pace.
    await dated('Later', day(5));
    expect(await run()).toEqual({ written: 1, removed: 0, refused: 0, failed: 0 });
    expect(asked()).toBe(1);
    expect(await db().admin('select failures, last_error, next_run_at < now() + interval \'1 minute\' as soon from private.calendar_syncs')).toEqual([{ failures: 0, last_error: null, soon: true }]);
    await set(`update public.tasks set title = 'Accepted' where id = $1`, id);
    await run();
    expect(titles()).toEqual(['Accepted', 'Later', 'Logo sheet']);
    // An event that is already there keeps its last accepted form.
    await set(`update public.tasks set title = 'Refused' where id = $1`, id);
    expect(await run()).toMatchObject({ refused: 1, failed: 0 });
    expect(titles()).toEqual(['Accepted', 'Later', 'Logo sheet']);
    await set(`update public.tasks set status = 'done' where id = $1`, id);
    await run();
    expect(titles()).toEqual(['Later', 'Logo sheet']);
  });

  it('waits when Google refuses the whole app, and sends everything once that is put right', async () => {
    let off = true;
    h.providers.on((call) => (off && call.url.pathname.includes('/events') ? { status: 403, json: { error: { code: 403, errors: [{ reason: 'accessNotConfigured' }] } } } : undefined));
    expect(await run()).toEqual({ written: 0, removed: 0, refused: 0, failed: 1 });
    off = false;
    expect(await run()).toMatchObject({ written: 1, failed: 0 });
  });

  it.each([
    ['ran out', `update private.integration_tokens set expires_at = now()`],
    ['was withdrawn early', 'select 1'],
  ])('gets one new token for all its requests when the old one %s', async (_name, sql) => {
    for (let i = 0; i < 6; i += 1) await dated(`Task ${i}`, day(4));
    await db().admin(sql);
    h.google.accessToken = 'google-access-2';
    const before = h.providers.to('oauth2.googleapis.com/token').length;
    expect(await run()).toEqual({ written: 7, removed: 0, refused: 0, failed: 0 });
    expect(h.providers.to('oauth2.googleapis.com/token')).toHaveLength(before + 1);
  });

  it('brings every member’s calendar up to date in one run', async () => {
    for (const user of [w.alice, w.bob, w.dave, w.gina]) {
      await h.connect(user, w.wsA, 'google_calendar');
      await choose(user, { tasks: 'all' });
    }
    expect(await run()).toEqual({ written: 5, removed: 0, refused: 0, failed: 0 });
    expect(h.google.calendars.size).toBe(5);
  });

  it('stops writing when the member disconnects', async () => {
    await run();
    await h.api(w.carol, { action: 'disconnect', workspaceId: w.wsA, provider: 'google_calendar' });
    await dated('Later', day(4));
    const before = h.providers.to('/calendar/v3').length;
    await run();
    expect(h.providers.to('/calendar/v3')).toHaveLength(before);
  });
});

describe('Figma files', () => {
  const link = 'https://www.figma.com/design/AbCdEf1234567890/Homepage?node-id=1-2';
  async function resource(user: TestUser, url = link) {
    return only(ok(await db().query<{ id: string }>(user, `insert into public.project_resources (workspace_id, project_id, kind, title, url) values ($1, $2, 'figma', 'Homepage', $3) returning id`, [w.wsA, project, url]))).id;
  }
  const details = (user: TestUser) => db().query(user, 'select name, editor_type, status, file_key from public.figma_files').then(ok);

  it('reads a linked file’s name, type and last edit, and nothing else about it', async () => {
    await h.connect(w.alice, w.wsA, 'figma');
    const id = await resource(w.alice);
    expect((await h.api(w.alice, { action: 'figma_details', resourceId: id })).status).toBe(200);
    expect(await details(w.carol)).toEqual([{ name: 'Homepage', editor_type: 'figma', status: 'ok', file_key: 'AbCdEf1234567890' }]);
    expect(await details(w.erin)).toEqual([]);
    expect(h.providers.to('api.figma.com/v1/files').map((call) => call.url.pathname)).toEqual(['/v1/files/AbCdEf1234567890/meta']);
    expect(JSON.stringify(await db().admin('select * from public.figma_files'))).not.toMatch(/thumbnail|someone/);
  });

  it('needs a Figma link, a connected account, and someone who may edit the link', async () => {
    const id = await resource(w.alice);
    expect((await h.api(w.alice, { action: 'figma_details', resourceId: id })).body.error.code).toBe('not_connected');
    for (const user of [w.carol, w.erin, w.mallory]) expect((await h.api(user, { action: 'figma_details', resourceId: id })).status, user.label).toBe(403);
    await h.connect(w.alice, w.wsA, 'figma');
    for (const url of ['https://example.com/design/AbCdEf1234567890', 'https://figma.com.evil.example/design/AbCdEf1234567890', 'https://www.figma.com/@someone']) {
      expect((await h.api(w.alice, { action: 'figma_details', resourceId: await resource(w.alice, url) })).body.error.code, url).toBe('not_a_file');
    }
    expect(h.providers.to('api.figma.com/v1/files')).toEqual([]);
  });

  it('refreshes later, notices a file that was closed off, and drops details with the link', async () => {
    await h.connect(w.alice, w.wsA, 'figma');
    const id = await resource(w.alice);
    await h.api(w.alice, { action: 'figma_details', resourceId: id });
    expect((await h.run()).figma).toEqual({ updated: 0, failed: 0 });
    const due = () => db().admin('update public.figma_files set next_refresh_at = now()');
    await due();
    expect((await h.run()).figma).toEqual({ updated: 1, failed: 0 });
    h.providers.on(({ url }) => (url.pathname.endsWith('/meta') ? { status: 404, json: { status: 404 } } : undefined));
    await due();
    await h.run();
    expect(await details(w.alice)).toMatchObject([{ status: 'unavailable', name: 'Homepage' }]);
    await set(`update public.project_resources set url = 'https://www.figma.com/design/ZzZzZz1234567890/x' where id = $1`, id);
    expect(await details(w.alice)).toEqual([]);
  });

  it('someone whose account can’t open the file changes nothing for the others', async () => {
    await h.connect(w.alice, w.wsA, 'figma');
    await h.connect(w.bob, w.wsA, 'figma');
    const id = await resource(w.alice);
    await h.api(w.alice, { action: 'figma_details', resourceId: id });
    for (const status of [404, 403]) {
      let closed = true;
      h.providers.on(({ url }) => (closed && url.pathname.endsWith('/meta') ? { status, json: { status } } : undefined));
      expect((await h.api(w.bob, { action: 'figma_details', resourceId: id })).status).toBeGreaterThanOrEqual(400);
      expect(await details(w.carol)).toMatchObject([{ status: 'ok', name: 'Homepage' }]);
      closed = false;
    }
    // The person the details came from still finds out.
    h.providers.on(({ url }) => (url.pathname.endsWith('/meta') ? { status: 404, json: { status: 404 } } : undefined));
    await h.api(w.alice, { action: 'figma_details', resourceId: id });
    expect(await details(w.carol)).toMatchObject([{ status: 'unavailable' }]);
  });

  it('can’t be written by a client', async () => {
    const id = await resource(w.alice);
    fails(await db().query(w.alice, `insert into public.figma_files (resource_id, workspace_id, file_key, name, linked_by) values ($1, $2, 'AbCdEf1234567890', 'x', $3)`, [id, w.wsA, w.alice.id]), '42501');
  });
});
