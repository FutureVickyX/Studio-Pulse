import { describe, expect, it, vi } from 'vitest';

import { formatDay, formatLongDay } from '../../../apps/web/src/lib/format';
import { gettingStartedKey, parseHidden, setupTasks, skippedKey } from '../../../apps/web/src/lib/gettingStarted';
import type { SetupFacts } from '../../../apps/web/src/lib/gettingStarted';

const on = (day: string) => ({ created_at: `${day}T12:00:00Z` });
const FRESH: SetupFacts = {
  workspace: { name: 'Northwind', role: 'owner' }, members: 1, projects: [], tasks: [], notes: [], hasTime: false,
};
const actions = { invite: vi.fn(), project: vi.fn(), task: vi.fn(), note: vi.fn() };
const steps = (over: Partial<SetupFacts> = {}) => setupTasks({ ...FRESH, ...over }, actions);
const step = (id: string, over: Partial<SetupFacts> = {}) => {
  const found = steps(over).find((task) => task.id === id);
  if (!found) throw new Error(`no step ${id}`);
  return found;
};

describe('Setup checklist', () => {
  it('starts with only the workspace done, dated when that is known', () => {
    expect(steps().filter((task) => task.done).map((task) => task.id)).toEqual(['workspace']);
    expect(step('workspace').when).toBeUndefined();
    expect(step('workspace', { createdAt: null }).when).toBeUndefined();
    expect(step('workspace', { createdAt: on('2026-12-04').created_at }).when).toBe(formatDay('2026-12-04'));
  });

  it('lets people skip everything but the workspace itself', () => {
    expect(steps().filter((task) => !task.optional).map((task) => task.id)).toEqual(['workspace']);
  });

  it('is finished when there are teammates, a project, a task, a note and the person’s own time', () => {
    const rows = [on('2026-12-05')];
    expect(steps({ members: 2, projects: rows, tasks: rows, notes: rows, hasTime: true }).every((task) => task.done)).toBe(true);
  });

  it('dates a step from the earliest row, whatever order they come in', () => {
    const projects = [on('2026-12-09'), on('2026-12-05'), on('2026-12-07')];
    expect(step('project', { projects })).toMatchObject({ detail: '3 projects', when: formatDay('2026-12-05') });
    expect(step('task', { tasks: [on('2026-12-06')] })).toMatchObject({ detail: '1 task', when: formatDay('2026-12-06') });
  });

  it('counts the team only by who joined, and moves on once someone is invited', () => {
    expect(step('team')).toMatchObject({ done: false, action: { label: 'Invite' } });
    const invited = step('team', { invited: 1 });
    expect(invited).toMatchObject({ done: false, action: undefined });
    expect(invited.detail).toContain('1 invitation pending');
    expect(step('team', { members: 3, invited: 2 })).toMatchObject({ done: true, detail: '3 members, 2 invitations pending' });
    expect(step('team', { members: 3 }).detail).toBe('3 members');
  });

  it('leaves out for members what only owners and admins can do', () => {
    const ids = (role: SetupFacts['workspace']['role']) => steps({ workspace: { name: 'Northwind', role } }).map((task) => task.id);
    expect(ids('member')).toEqual(['workspace', 'task', 'note', 'desktop']);
    expect(ids('admin')).toEqual(ids('owner'));
  });

  it('opens the right thing, and offers no button where there is nothing to open', () => {
    for (const [id, action] of [['team', 'invite'], ['project', 'project'], ['task', 'task'], ['note', 'note']] as const) {
      step(id).action?.onSelect();
      expect(actions[action]).toHaveBeenCalledOnce();
    }
    expect(step('desktop').action).toBeUndefined();
    expect(step('desktop').detail).toContain('Northwind');
  });

  it('is hidden per person and workspace', () => {
    expect(new Set([gettingStartedKey('u1', 'w1'), gettingStartedKey('u1', 'w2'), gettingStartedKey('u2', 'w1'), skippedKey('u1', 'w1'), skippedKey('u1', 'w2'), skippedKey('u2', 'w1')]).size).toBe(6);
    expect([null, '', 'false', '{', 'true'].map(parseHidden)).toEqual([false, false, false, false, true]);
  });
});

it('shows a date that no calendar has as it is, instead of failing', () => {
  for (const day of ['300000-01-01', 'infinity']) expect([formatDay(day), formatLongDay(day)]).toEqual([day, day]);
});
