/**
 * live_activity: what a device is recording right now. Written only through set_live_activity, as
 * yourself, into a workspace you belong to; read by exactly the people who may read that person's
 * time_entries, and only while it is fresh.
 */

import { describe, expect, it } from 'vitest';

import { PERMISSION_DENIED, buildWorld, fails, ok, only, removeMember, setVisibility, useDatabase, uuidv7 } from './fixtures';
import type { World } from './fixtures';
import type { TestUser } from './harness';

const db = useDatabase();

const DEVICE = '7d0f4c62-3a51-4c41-9a8e-0c7f1d2b9e10';
const LAPTOP = '1b8f0d0e-52c1-4e0f-8b7e-6f3a2d9c4b55';

const interval = (overrides: Record<string, unknown> = {}) => ({
  entryId: uuidv7(), applicationId: 'figma', applicationName: 'Figma', kind: 'active',
  startedAt: new Date(Date.now() - 60_000).toISOString(), ...overrides,
});

function share(who: TestUser, workspaceId: string, value: unknown, { device = DEVICE, uploaded = false } = {}) {
  return db().query(who, 'select public.set_live_activity($1, $2, $3::jsonb, $4)', [
    workspaceId, device, value === null ? null : JSON.stringify(value), uploaded,
  ]);
}

interface Live { user_id: string; device_id: string; application_name: string | null; workspace_id: string; uploaded_at: Date | null }

async function seenBy(who: TestUser, workspaceId: string): Promise<Live[]> {
  return ok(await db().query<Live & Record<string, unknown>>(who, 'select * from public.live_activity where workspace_id = $1 order by user_id, device_id', [workspaceId]));
}

const people = (rows: readonly Live[]) => rows.map((row) => row.user_id).sort();

describe('writing', () => {
  it('keeps one row per device: the latest interval replaces the one before', async () => {
    const w = await buildWorld(db());
    ok(await share(w.carol, w.wsA, interval()));
    ok(await share(w.carol, w.wsA, interval({ applicationId: 'blender', applicationName: '  Blender ' })));
    ok(await share(w.carol, w.wsA, interval(), { device: LAPTOP }));
    const rows = await seenBy(w.carol, w.wsA);
    expect(rows.map((row) => row.application_name).sort()).toEqual(['Blender', 'Figma']);
  });

  it('clears the interval when nothing is being recorded, and keeps the row', async () => {
    const w = await buildWorld(db());
    ok(await share(w.carol, w.wsA, interval()));
    ok(await share(w.carol, w.wsA, null));
    expect(only(await seenBy(w.carol, w.wsA))).toMatchObject({ entry_id: null, application_id: null, application_name: null, kind: null, started_at: null });
  });

  it('remembers the last upload until the next one', async () => {
    const w = await buildWorld(db());
    ok(await share(w.carol, w.wsA, interval()));
    expect(only(await seenBy(w.carol, w.wsA)).uploaded_at).toBeNull();
    ok(await share(w.carol, w.wsA, interval(), { uploaded: true }));
    const uploaded = only(await seenBy(w.carol, w.wsA)).uploaded_at;
    expect(uploaded).not.toBeNull();
    ok(await share(w.carol, w.wsA, interval()));
    expect(only(await seenBy(w.carol, w.wsA)).uploaded_at).toEqual(uploaded);
  });

  it('moves with the device to another workspace instead of staying live in both', async () => {
    const w = await buildWorld(db());
    ok(await share(w.gina, w.wsA, interval()));
    ok(await share(w.gina, w.wsB, interval()));
    expect(await seenBy(w.gina, w.wsA)).toEqual([]);
    expect(await seenBy(w.gina, w.wsB)).toHaveLength(1);
  });

  it('refuses people outside the workspace, removed members and anyone signed out', async () => {
    const w = await buildWorld(db());
    fails(await share(w.mallory, w.wsA, interval()), '42501', /not a member/);
    fails(await share(w.frank, w.wsA, interval()), '42501', /not a member/);
    ok(await removeMember(db(), w.alice, w.wsA, w.dave));
    fails(await share(w.dave, w.wsA, interval()), '42501', /not a member/);
  });

  it('cannot be written around the function', async () => {
    const w = await buildWorld(db());
    ok(await share(w.carol, w.wsA, interval()));
    for (const sql of [
      `insert into public.live_activity (user_id, device_id, workspace_id) values ('${w.alice.id}', gen_random_uuid(), '${w.wsA}')`,
      `update public.live_activity set application_name = 'Other'`,
      `delete from public.live_activity`,
    ]) fails(await db().query(w.carol, sql), '42501', PERMISSION_DENIED);
  });

  it.each([
    ['half an interval', { kind: undefined }, '23514'],
    ['an unknown kind', { kind: 'busy' }, '23514'],
    ['a bad application id', { applicationId: '../etc' }, '23514'],
    ['an oversized name', { applicationName: 'x'.repeat(81) }, '23514'],
    ['a start more than 31 days ago', { startedAt: '2026-01-01T00:00:00Z' }, '22023'],
    ['a start that is not a time', { startedAt: 'soon' }, '22007'],
    ['a start two days ahead', { startedAt: new Date(Date.now() + 2 * 86_400_000).toISOString() }, '22023'],
    ['a start at no time at all', { startedAt: 'infinity' }, '22023'],
  ])('refuses %s', async (_name, overrides, code) => {
    const w = await buildWorld(db());
    fails(await share(w.carol, w.wsA, interval(overrides)), code);
  });

  it('refuses anything but an object', async () => {
    const w = await buildWorld(db());
    fails(await share(w.carol, w.wsA, [interval()]), '22023', /JSON object/);
  });
});

describe('reading', () => {
  async function everyoneLive(): Promise<World> {
    const w = await buildWorld(db());
    for (const user of [w.alice, w.bob, w.carol, w.gina]) ok(await share(user, w.wsA, interval()));
    return w;
  }

  it('is private by default: everyone sees only themselves, owners included', async () => {
    const w = await everyoneLive();
    for (const user of [w.alice, w.bob, w.carol, w.gina]) expect(people(await seenBy(user, w.wsA))).toEqual([user.id]);
    for (const user of [w.erin, w.mallory]) expect(await seenBy(user, w.wsA)).toEqual([]);
  });

  it("shows owners and admins everyone with 'admins' visibility, and members still only themselves", async () => {
    const w = await everyoneLive();
    ok(await setVisibility(db(), w.alice, w.wsA, 'admins'));
    const all = [w.alice, w.bob, w.carol, w.gina].map((user) => user.id).sort();
    for (const user of [w.alice, w.bob]) expect(people(await seenBy(user, w.wsA))).toEqual(all);
    // gina is an admin elsewhere: that role doesn't count here.
    for (const user of [w.carol, w.gina]) expect(people(await seenBy(user, w.wsA))).toEqual([user.id]);
    expect(await seenBy(w.erin, w.wsA)).toEqual([]);
  });

  it('stops being readable 90 seconds after the last signal, for the person too', async () => {
    const w = await everyoneLive();
    ok(await setVisibility(db(), w.alice, w.wsA, 'admins'));
    await db().admin(`update public.live_activity set updated_at = now() - interval '89 seconds' where user_id = $1`, [w.bob.id]);
    await db().admin(`update public.live_activity set updated_at = now() - interval '91 seconds' where user_id = $1`, [w.carol.id]);
    expect(people(await seenBy(w.alice, w.wsA))).not.toContain(w.carol.id);
    expect(people(await seenBy(w.alice, w.wsA))).toContain(w.bob.id);
    expect(await seenBy(w.carol, w.wsA)).toEqual([]);
    ok(await share(w.carol, w.wsA, interval()));
    expect(await seenBy(w.carol, w.wsA)).toHaveLength(1);
  });

  it('goes with the workspace', async () => {
    const w = await everyoneLive();
    ok(await db().query(w.alice, 'delete from public.workspaces where id = $1', [w.wsA]));
    expect(await db().admin('select 1 from public.live_activity where workspace_id = $1', [w.wsA])).toEqual([]);
    // Everyone subscribed hears of a deleted row, by its primary key: it must not name a person.
    expect(await db().admin(`select a.attname from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
      where i.indrelid = 'public.live_activity'::regclass and i.indisprimary`)).toEqual([{ attname: 'id' }]);
  });
});
