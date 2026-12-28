import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SetupChecklist, Stepper, nextSetupTask, parseSkipped, withoutSkipped } from '@studio-pulse/ui';
import type { SetupTask } from '@studio-pulse/ui';

const noop = () => {};
const action = { label: 'Open', onSelect: noop };
const task = (id: string, rest: Partial<SetupTask> = {}): SetupTask => ({ id, title: `Task ${id}`, detail: `About ${id}`, done: false, ...rest });
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const checklist = (tasks: readonly SetupTask[]) =>
  renderToStaticMarkup(createElement(SetupChecklist, { title: 'Getting started', tasks, onHide: noop, onSkip: noop }));
const states = (html: string) => [...html.matchAll(/data-state="(\w+)"/g)].map(([, state]) => state);

describe('nextSetupTask', () => {
  it('is the first one left that can be done here', () => {
    const tasks = [task('a', { done: true, action }), task('b'), task('c', { action }), task('d', { action })];
    expect(nextSetupTask(tasks)?.id).toBe('c');
  });

  it('is nothing when all that is left happens elsewhere', () => {
    expect(nextSetupTask([task('a', { done: true }), task('b')])).toBeUndefined();
  });
});

describe('SetupChecklist', () => {
  it('counts what is done and marks one task as next', () => {
    const html = checklist([task('a', { done: true, when: 'Dec 2' }), task('b', { action }), task('c', { action })]);
    expect(text(html)).toContain('1 of 3 done');
    expect(states(html)).toEqual(['done', 'next', 'todo']);
    expect(html).not.toContain('Up next');
  });

  it('offers to skip what is optional and still to do, and nothing else', () => {
    const html = checklist([
      task('a', { done: true, optional: true, action }), task('b', { action }), task('c', { optional: true, action }), task('d', { optional: true }),
    ]);
    expect([...html.matchAll(/aria-label="(Skip[^"]*)"/g)].map(([, label]) => label)).toEqual(['Skip: Task c', 'Skip: Task d']);
  });

  it('shows a date only on a finished task, and no button there', () => {
    const html = checklist([task('a', { done: true, when: 'Dec 2', action }), task('b', { when: 'Dec 3' })]);
    expect(html).toContain('Dec 2');
    expect(html).not.toContain('Dec 3');
    expect(text(html)).not.toContain('Open');
  });
});

describe('skipping', () => {
  const tasks = [task('a', { done: true }), task('b', { optional: true }), task('c', { optional: true }), task('d')];

  it('takes a skipped step off the list, but never one that is done or needed', () => {
    expect(withoutSkipped(tasks, ['a', 'b', 'd']).map(({ id }) => id)).toEqual(['a', 'c', 'd']);
  });

  it('leaves no list once all that is left was skipped', () => {
    expect(withoutSkipped(tasks.slice(0, 3), ['b', 'c'])).toEqual([]);
  });

  it('reads what was stored, and nothing from anything else', () => {
    expect(parseSkipped('["b","c"]')).toEqual(['b', 'c']);
    for (const text of [null, '', 'true', '{"b":1}', '[1,"b"', '[1]']) expect(parseSkipped(text)).toEqual([]);
  });
});

describe('Stepper', () => {
  const html = renderToStaticMarkup(createElement(Stepper, { steps: ['Workspace', 'Team', 'Invite'], current: 1, label: 'Setup' }));

  it('marks one step as current and the ones before it as done', () => {
    expect(states(html)).toEqual(['done', 'current', 'todo']);
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
  });

  it('says a finished step is done in words, not only with a tick', () => {
    expect(text(html)).toContain('Workspace (done)');
  });
});
