/// <reference types="vite/client" />
// ReportsTab and App import the '@studio-pulse/ui' entry (an SVG asset) and App reads
// `import.meta.env`: the reference gives the root type check the web app's Vite types.

/**
 * Client reports (Phase 4A), the composer's and the app's decisions as pure functions (the unit
 * tests have no DOM to click in): what a draft may send, what a failed publish withdraws, which
 * report the tab shows, which previews are stale, which report id a preview gets, what is reloaded
 * on Retry, when the query cache is kept, and what the share page asks and shows.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { StudioPulseClient } from '@studio-pulse/database';

import { keepsCache } from '../../../apps/web/src/app/App';
import type { Problem } from '../../../apps/web/src/lib/errors';
import { arrivedPreview, listedDraft, parseReportSnapshot, pickReport, previewReportId, publishFailure } from '../../../apps/web/src/lib/projectModel';
import type { ReportDraft, UnconfirmedPublish } from '../../../apps/web/src/lib/projectModel';
import { reloadQueries } from '../../../apps/web/src/views/project/ReportsTab';
import { SharedReportPage, loadSharedReport, sharedPageStart } from '../../../apps/web/src/views/project/SharedReportPage';

function draft(over: Partial<ReportDraft> = {}): ReportDraft {
  return { title: 'December update', message: 'Hello', milestoneIds: [], deliverableIds: [], noteIds: [], includeDescriptions: true, ...over };
}

const RAW = {
  formatVersion: 1,
  title: 'December update',
  project: { name: 'Website', status: 'active', startDate: null, dueDate: null },
  message: null,
  milestones: { completed: [], upcoming: [] },
  deliverables: { completed: [], pending: [] },
  notes: [],
};

describe('listedDraft: only what the composer still lists is counted and sent', () => {
  it('drops selected ids that are no longer listed, keeping the draft’s order and other fields', () => {
    const input = draft({ milestoneIds: ['m1', 'm2', 'm3'], deliverableIds: ['d2', 'd1'], noteIds: ['n1', 'n2'] });
    const listed = listedDraft(input, { milestoneIds: ['m3', 'm1'], deliverableIds: ['d1', 'd2', 'd3'], noteIds: ['n2'] });
    expect(listed).toEqual({ ...input, milestoneIds: ['m1', 'm3'], deliverableIds: ['d2', 'd1'], noteIds: ['n2'] });
    // A teammate archived m2 and made n1 private: the counts read 2/2 and 1, never 3/2.
    expect(listed.milestoneIds.length).toBeLessThanOrEqual(2);
    expect(input.milestoneIds).toEqual(['m1', 'm2', 'm3']); // the draft keeps them, should they come back
  });

  it('is empty when nothing is listed, and unchanged when everything is', () => {
    const input = draft({ milestoneIds: ['m1'], deliverableIds: ['d1'], noteIds: ['n1'] });
    expect(listedDraft(input, { milestoneIds: [], deliverableIds: [], noteIds: [] })).toEqual({ ...input, milestoneIds: [], deliverableIds: [], noteIds: [] });
    expect(listedDraft(input, { milestoneIds: ['m1'], deliverableIds: ['d1'], noteIds: ['n1'] })).toEqual(input);
  });
});

describe('publishFailure: what a failed publish does to the approved preview', () => {
  it('withdraws it after a changed project (40001), asking for a new preview', () => {
    const result = publishFailure({ kind: 'conflict', message: 'The project changed after the preview.', code: '40001' });
    expect(result.withdraw).toBe(true);
    expect(result.maybeStored).toBe(false);
    expect(result.problem.kind).toBe('conflict');
    expect(result.problem.code).toBe('40001');
    expect(result.problem.message).toMatch(/nothing was published/i);
    expect(result.problem.message).toMatch(/Preview it again/);
  });

  it('withdraws it after a refused selection (22023), keeping the database’s reason', () => {
    const problem: Problem = { kind: 'invalid', message: 'A selected milestone is not an active milestone of this project.', code: '22023' };
    expect(publishFailure(problem)).toEqual({
      withdraw: true,
      maybeStored: false,
      problem: { ...problem, message: 'A selected milestone is not an active milestone of this project. Nothing was published. Preview the report again.' },
    });
  });

  it('keeps it after a lost connection, which may have stored it: publishing again is safe (same report id)', () => {
    const result = publishFailure({ kind: 'network', message: 'Can’t reach Studio Pulse right now.' });
    expect(result.withdraw).toBe(false);
    expect(result.maybeStored).toBe(true);
    expect(result.problem.kind).toBe('network');
    expect(result.problem.message).toMatch(/safe to publish again/);
  });

  it('keeps it for anything else, prefixed', () => {
    for (const kind of ['unknown', 'permission', 'session', 'notFound'] as const) {
      const result = publishFailure({ kind, message: 'Something went wrong.' });
      expect(result, kind).toEqual({ withdraw: false, maybeStored: false, problem: { kind, message: 'Couldn’t publish: Something went wrong.' } });
    }
  });
});

describe('pickReport: the published report the tab shows', () => {
  const rows = [{ id: 'r2' }, { id: 'r1' }];

  it('shows the newest when none is picked, and the picked one when it is listed', () => {
    expect(pickReport(rows, null, false)).toEqual({ report: { id: 'r2' }, waiting: false, pin: 'r2' });
    expect(pickReport(rows, null, true)).toEqual({ report: { id: 'r2' }, waiting: false, pin: 'r2' });
    expect(pickReport(rows, 'r1', false)).toEqual({ report: { id: 'r1' }, waiting: false, pin: null });
    expect(pickReport([], null, false)).toEqual({ report: null, waiting: false, pin: null });
  });

  it('pins the newest shown while none is picked, so a teammate’s new report doesn’t replace it', () => {
    const shown = pickReport(rows, null, false);
    expect(shown.pin).toBe('r2');
    // A teammate publishes r3 (listed first, the list reloading): the pinned r2 stays.
    const withNewer = [{ id: 'r3' }, ...rows];
    expect(pickReport(withNewer, shown.pin, true)).toEqual({ report: { id: 'r2' }, waiting: false, pin: null });
    expect(pickReport(withNewer, shown.pin, false)).toEqual({ report: { id: 'r2' }, waiting: false, pin: null });
    // Unpinned, r3 would have replaced it (and with it the share links shown).
    expect(pickReport(withNewer, null, false).report).toEqual({ id: 'r3' });
  });

  it('waits for one just published instead of showing (and sharing) the previous report', () => {
    expect(pickReport(rows, 'r3', true)).toEqual({ report: null, waiting: true, pin: null });
    expect(pickReport([], 'r3', true)).toEqual({ report: null, waiting: true, pin: null });
    // The reload is over and it is still not there: nothing, rather than another report.
    expect(pickReport(rows, 'r3', false)).toEqual({ report: null, waiting: false, pin: null });
  });
});

describe('previewReportId: a publish whose response was lost is never stored twice', () => {
  const options = { title: 'December update', message: '', milestoneIds: ['m1'], deliverableIds: [], noteIds: ['n1', 'n2'], includeDescriptions: true, timeZone: 'UTC' };
  const lost: UnconfirmedPublish = { reportId: 'report-x', options, snapshot: RAW };

  it('mints a new id for every preview when no publish is unconfirmed', () => {
    const mint = vi.fn(() => 'report-new');
    expect(previewReportId(null, options, RAW, mint)).toBe('report-new');
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('reuses the unconfirmed id for the same options and an identical snapshot, in any key order', () => {
    const mint = vi.fn(() => 'report-new');
    const sameOptions = { timeZone: 'UTC', includeDescriptions: true, noteIds: ['n1', 'n2'], deliverableIds: [], milestoneIds: ['m1'], message: '', title: 'December update' };
    // As the database may return it again: equal jsonb, every key in another order.
    const reversed = (value: object) => Object.fromEntries(Object.entries(value).reverse());
    const sameSnapshot = { ...reversed(RAW), project: reversed(RAW.project) };
    expect(Object.keys(sameSnapshot)).not.toEqual(Object.keys(RAW));
    expect(previewReportId(lost, sameOptions, sameSnapshot, mint)).toBe('report-x');
    expect(mint).not.toHaveBeenCalled();
  });

  it('mints a new id when the options or the snapshot differ in any way', () => {
    const mint = () => 'report-new';
    for (const other of [
      { ...options, title: 'January update' },
      { ...options, noteIds: ['n2', 'n1'] }, // the notes in another order are another report
      { ...options, noteIds: ['n1'] },
      { ...options, includeDescriptions: false },
      { ...options, timeZone: 'Europe/Paris' },
      { ...options, extra: true },
    ]) {
      expect(previewReportId(lost, other, RAW, mint), JSON.stringify(other)).toBe('report-new');
    }
    for (const other of [
      { ...RAW, message: 'Hello' },
      { ...RAW, project: { ...RAW.project, dueDate: '2027-01-31' } },
      { ...RAW, notes: [{ title: 'Next steps', body: 'Review' }] },
      { ...RAW, formatVersion: '1' },
      [RAW],
      null,
    ]) {
      expect(previewReportId(lost, options, other, mint), JSON.stringify(other)).toBe('report-new');
    }
  });
});

describe('arrivedPreview: a preview asked for before the latest edit is dropped', () => {
  it('shows the preview of the current draft', () => {
    expect(arrivedPreview(3, 3, RAW)).toEqual({ status: 'ready', report: parseReportSnapshot(RAW) });
  });

  it('drops one requested before an edit, readable or not', () => {
    expect(arrivedPreview(2, 3, RAW)).toEqual({ status: 'stale' });
    expect(arrivedPreview(2, 3, { formatVersion: 2 })).toEqual({ status: 'stale' });
  });

  it('says when the current preview is in a format the page does not know', () => {
    expect(arrivedPreview(0, 0, { formatVersion: 2 })).toEqual({ status: 'unreadable' });
    expect(arrivedPreview(0, 0, null)).toEqual({ status: 'unreadable' });
  });
});

describe('reloadQueries: the composer’s Retry', () => {
  function query(failed: boolean) {
    return { problem: failed ? ({ kind: 'network', message: 'offline' } satisfies Problem) : null, reload: vi.fn(async () => undefined) };
  }

  it('reloads only the queries that failed on Retry', () => {
    const plan = query(true);
    const deliverables = query(false);
    const notes = query(true);
    reloadQueries([plan, deliverables, notes], true);
    expect(plan.reload).toHaveBeenCalledTimes(1);
    expect(deliverables.reload).not.toHaveBeenCalled();
    expect(notes.reload).toHaveBeenCalledTimes(1);
  });

  it('reloads every query after a refused selection', () => {
    const all = [query(false), query(true), query(false)];
    reloadQueries(all, false);
    for (const q of all) expect(q.reload).toHaveBeenCalledTimes(1);
  });
});

describe('keepsCache: the query cache is kept only for the same signed-in user', () => {
  it('keeps it for the user it was filled for', () => {
    expect(keepsCache('u1', 'u1')).toBe(true);
  });

  it('clears it for nobody, a first sign-in, or another user', () => {
    expect(keepsCache('u1', null)).toBe(false); // signed out (meanwhile, in another tab)
    expect(keepsCache(null, null)).toBe(false);
    expect(keepsCache(null, 'u1')).toBe(false); // nothing is known about whose rows it holds
    expect(keepsCache('u1', 'u2')).toBe(false); // another user signed in while a share link was open
  });
});

describe('SharedReportPage: what the share page asks and shows', () => {
  const TOKEN = '0123456789abcdef'.repeat(4);
  const PUBLISHED = '2026-12-01T09:00:00.000Z';
  const EXPIRES = '2026-12-31T09:00:00.000Z';
  /** Lets the answer of a resolved request arrive (every pending promise callback runs first). */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  function fakeClient(answer: { data: unknown; error: unknown }) {
    const rpc = vi.fn(async (_name: string, _args: unknown) => answer);
    const from = vi.fn();
    return { client: { rpc, from } as unknown as StudioPulseClient, rpc, from };
  }

  it('sharedPageStart: a malformed link starts unavailable, a token starts loading', () => {
    expect(sharedPageStart(null)).toBe('unavailable');
    expect(sharedPageStart(TOKEN)).toBe('loading');
  });

  it('loadSharedReport: a malformed link asks the database nothing and shows nothing new', async () => {
    const { client, rpc, from } = fakeClient({ data: null, error: null });
    const show = vi.fn();
    const stop = loadSharedReport(client, null, show);
    await settle();
    stop();
    expect(rpc).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
  });

  it('loadSharedReport: reads the token once and shows the report', async () => {
    const { client, rpc, from } = fakeClient({ data: { report: RAW, publishedAt: PUBLISHED, expiresAt: EXPIRES }, error: null });
    const show = vi.fn();
    loadSharedReport(client, TOKEN, show);
    await settle();
    expect(rpc.mock.calls).toEqual([['read_shared_project_report', { p_token: TOKEN }]]);
    expect(from).not.toHaveBeenCalled();
    expect(show.mock.calls).toEqual([[{ status: 'loading' }], [{ status: 'ready', report: parseReportSnapshot(RAW), publishedAt: PUBLISHED, expiresAt: EXPIRES }]]);
  });

  it('loadSharedReport: an unknown link or an unreadable report is unavailable, a failure can be retried', async () => {
    for (const data of [null, { report: { formatVersion: 2 }, publishedAt: PUBLISHED, expiresAt: EXPIRES }]) {
      const show = vi.fn();
      loadSharedReport(fakeClient({ data, error: null }).client, TOKEN, show);
      await settle();
      expect(show.mock.calls.at(-1), JSON.stringify(data)).toEqual([{ status: 'unavailable' }]);
    }
    const show = vi.fn();
    loadSharedReport(fakeClient({ data: null, error: { message: 'TypeError: Failed to fetch' } }).client, TOKEN, show);
    await settle();
    expect(show.mock.calls.at(-1)?.[0]).toMatchObject({ status: 'failed', problem: { kind: 'network' } });
  });

  it('loadSharedReport: an answer arriving after the cleanup is dropped', async () => {
    const { client } = fakeClient({ data: { report: RAW, publishedAt: PUBLISHED, expiresAt: EXPIRES }, error: null });
    const show = vi.fn();
    const stop = loadSharedReport(client, TOKEN, show);
    stop();
    await settle();
    expect(show.mock.calls).toEqual([[{ status: 'loading' }]]);
  });

  // A server render runs no effects: this shows the markup of the first state, nothing about requests.
  it('renders “This link isn’t available” at once for a malformed link (server render)', () => {
    const { client } = fakeClient({ data: null, error: null });
    const html = renderToStaticMarkup(createElement(SharedReportPage, { client, token: null }));
    expect(html).toContain('This link isn’t available');
    expect(html).not.toContain('Loading the report');
  });
});
