import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SetupChecklist, Stepper, nextSetupTask } from '@studio-pulse/ui';
import type { SetupTask } from '@studio-pulse/ui';

const noop = () => {};
const action = { label: 'Open', onSelect: noop };
const task = (id: string, rest: Partial<SetupTask> = {}): SetupTask => ({ id, title: `Task ${id}`, detail: `About ${id}`, done: false, ...rest });
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const checklist = (tasks: readonly SetupTask[]) =>
  renderToStaticMarkup(createElement(SetupChecklist, { title: 'Getting started', tasks, onHide: noop }));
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
    expect(html.match(/Up next/g)).toHaveLength(1);
  });

  it('shows a date only on a finished task, and no button there', () => {
    const html = checklist([task('a', { done: true, when: 'Dec 2', action }), task('b', { when: 'Dec 3' })]);
    expect(html).toContain('Dec 2');
    expect(html).not.toContain('Dec 3');
    expect(text(html)).not.toContain('Open');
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
