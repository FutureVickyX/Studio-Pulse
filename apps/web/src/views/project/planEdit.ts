/**
 * Pure decisions behind the project tabs (no React, no I/O): which fields a milestone or
 * deliverable save sends, which task links it changes, how a saved row enters the cached plan,
 * when the Activity tab keeps "Show older" on screen, and when a tab change brings the tab bar
 * back into view. Unit-tested in tests/unit/web/project-plan.test.ts.
 */

import { withRow } from '../../lib/model';
import type { Task } from '../../lib/model';
import type { Deliverable, Milestone } from '../../lib/projectModel';

// ---------------------------------------------------------------------------------------------
// Saving a milestone or deliverable
// ---------------------------------------------------------------------------------------------

/**
 * The newest of the copies a dialog holds of one row (as listed, as a conflict reported it, as it
 * last saved it): whichever has the highest version, the first on a tie. Archiving, the
 * responsible member and the version a Restore sends are read from it, so a list that has not
 * caught up yet neither offers a change the database now refuses nor sends a stale version.
 */
export function latestRow<T extends { readonly version: number }>(...rows: readonly (T | null | undefined)[]): T | undefined {
  let latest: T | undefined;
  for (const row of rows) if (row && (latest === undefined || row.version > latest.version)) latest = row;
  return latest;
}

/**
 * The fields among `keys` that `local` changed compared with `base`, the row the dialog started
 * from (or last saved). Only these are sent, so a save over a teammate's newer version keeps
 * every field the user did not touch as the teammate left it. Text is compared trimmed on both
 * sides: the dialog trims a title with JS (all whitespace), the database with btrim (spaces
 * only), so a stored "Homepage\t" left untouched must not count as a change and overwrite a
 * teammate's rename.
 */
export function changedFields<F extends object, K extends keyof F>(base: Pick<F, K>, local: F, keys: readonly K[]): Partial<Pick<F, K>> {
  const same = (a: unknown, b: unknown) => (typeof a === 'string' && typeof b === 'string' ? a.trim() === b.trim() : a === b);
  const patch: Partial<Pick<F, K>> = {};
  for (const key of keys) if (!same(local[key], base[key])) patch[key] = local[key];
  return patch;
}

export type MilestoneFields = Pick<Milestone, 'title' | 'description' | 'internal_notes' | 'status' | 'target_date' | 'owner_id'>;
const MILESTONE_FIELDS = ['title', 'description', 'internal_notes', 'status', 'target_date', 'owner_id'] as const satisfies readonly (keyof MilestoneFields)[];

export function milestonePatch(base: MilestoneFields, local: MilestoneFields): Partial<MilestoneFields> {
  return changedFields(base, local, MILESTONE_FIELDS);
}

export type DeliverableFields = Pick<Deliverable, 'title' | 'description' | 'status' | 'due_date' | 'delivery_url' | 'milestone_id' | 'owner_id'>;
/** What the responsible member may change on their deliverable. */
const DELIVERABLE_WORK_FIELDS = ['title', 'description', 'status', 'due_date', 'delivery_url'] as const satisfies readonly (keyof DeliverableFields)[];
/** Only the project's editors reassign or move a deliverable (project_deliverables_guard_fields: 42501). */
const DELIVERABLE_MANAGE_FIELDS = ['milestone_id', 'owner_id'] as const satisfies readonly (keyof DeliverableFields)[];

/** `canManage`: a project editor on an active project. Archiving is never part of a save. */
export function deliverablePatch(base: DeliverableFields, local: DeliverableFields, canManage: boolean): Partial<DeliverableFields> {
  return changedFields<DeliverableFields, keyof DeliverableFields>(
    base,
    local,
    canManage ? [...DELIVERABLE_WORK_FIELDS, ...DELIVERABLE_MANAGE_FIELDS] : DELIVERABLE_WORK_FIELDS,
  );
}

/**
 * The user moved or reassigned the deliverable but may no longer do so (no longer the lead, say,
 * while the dialog was open). `deliverablePatch` would leave those fields out and the save would
 * report success, so the dialog stops instead.
 */
export function reassignsWithoutRight(base: DeliverableFields, local: DeliverableFields, canManage: boolean): boolean {
  return !canManage && DELIVERABLE_MANAGE_FIELDS.some((key) => local[key] !== base[key]);
}

/**
 * `plan` with `row` (just returned by the server) in place of its copy in `plan[list]`, or added
 * when it is new; a cached copy at a newer version is kept (`withRow`). A dialog closed and
 * reopened before the refetch lands then starts from this version, not the listed one, so its
 * next save is not reported as a conflict with the user's own.
 */
export function withPlanRow<K extends string, R extends { readonly id: string; readonly version: number }, P extends { readonly [key in K]: readonly R[] }>(
  plan: P,
  list: K,
  row: R,
): P {
  return { ...plan, [list]: withRow(plan[list], row) };
}

// ---------------------------------------------------------------------------------------------
// Task links
// ---------------------------------------------------------------------------------------------

/** The ids of the tasks the list says belong to the project (archived ones included). */
export function tasksOfProject(tasks: readonly Pick<Task, 'id' | 'project_id'>[] | undefined, projectId: string): Set<string> {
  return new Set((tasks ?? []).filter((t) => t.project_id === projectId).map((t) => t.id));
}

/**
 * The links a save applies, as `setLinkedTasks(current, wanted)` takes them. `initial` is what was
 * linked when the dialog opened (or at its last successful save), not what is linked now, so a
 * link a teammate added or removed meanwhile is left alone. A newly ticked task is linked only
 * while the list still has it in this project (moved or deleted meanwhile, the database refuses
 * the whole request with 22023). One linked from the start is kept as it is: no request either
 * way, so a task list that has not caught up (or failed to load) never removes a link.
 *
 * `uncertain`: tasks an earlier, failed save tried to link or unlink (`afterLinkStep`), so maybe
 * changed. Each is sent as the user wants it now: linked when ticked (an upsert ignores a link
 * that exists), unlinked when not (deleting an absent link changes nothing). A ticked one the list
 * no longer has in the project gets no request either way, like a newly ticked one.
 */
export function linkChanges(
  initial: readonly string[],
  wanted: readonly string[],
  projectTaskIds: ReadonlySet<string>,
  uncertain: readonly string[] = [],
): { current: string[]; wanted: string[] } {
  const unsure = new Set(uncertain);
  const want = [...new Set(wanted)];
  const wantedSet = new Set(want);
  const known = new Set(initial.filter((id) => !unsure.has(id)));
  return {
    // (initial − uncertain) ∪ (uncertain − wanted)
    current: [...new Set([...known, ...[...unsure].filter((id) => !wantedSet.has(id))])],
    wanted: want.filter((id) => known.has(id) || projectTaskIds.has(id)),
  };
}

/** What a dialog knows of its links between saves: `initial` for `linkChanges`, and the `uncertain` ids. */
export interface LinkState {
  readonly initial: readonly string[];
  readonly uncertain: readonly string[];
}

/**
 * After a link step: done, the wanted links are what is linked and nothing is uncertain. Failed,
 * part of it may have gone through (the upserts, say, and not the deletes), so every task it
 * tried to link or unlink is uncertain until a later save goes through.
 */
export function afterLinkStep(state: LinkState, links: { current: readonly string[]; wanted: readonly string[] }, ok: boolean): LinkState {
  if (ok) return { initial: links.wanted, uncertain: [] };
  const current = new Set(links.current);
  const wanted = new Set(links.wanted);
  const tried = [...links.wanted.filter((id) => !current.has(id)), ...links.current.filter((id) => !wanted.has(id))];
  return { initial: state.initial, uncertain: [...new Set([...state.uncertain, ...tried])] };
}

// ---------------------------------------------------------------------------------------------
// Activity paging and the tab bar
// ---------------------------------------------------------------------------------------------

export interface ActivityPage<T> {
  /** The page asked for, or the last one shown while a larger one loads. */
  readonly events: readonly T[] | undefined;
  /** A larger page was asked for and has not arrived: the button stays (pending, or retrying after a failure). */
  readonly waiting: boolean;
  /** Show "Show older". */
  readonly more: boolean;
}

/**
 * `data`: the newest `limit` events, undefined while that query loads; `kept`: the last list
 * shown. The button stays while a larger page loads, so it keeps focus and shows it is working;
 * it goes once fewer than `limit` events come back or `max` (the API's page) is reached.
 */
export function activityPage<T>(data: readonly T[] | undefined, kept: readonly T[] | undefined, limit: number, max: number): ActivityPage<T> {
  const waiting = data === undefined && kept !== undefined;
  const events = data ?? kept;
  return { events, waiting, more: waiting || (events !== undefined && events.length >= limit && limit < max) };
}

/**
 * Tabs keep the scroll position, so a link low on one tab opens the next one part-way down:
 * after a tab change the tab bar is brought back when it is above the scrolled area. `barTop` and
 * `viewTop` are client-rect tops (the tab bar's and the scrolling area's); a pixel of rounding is
 * not "above".
 */
export function tabBarAboveView(barTop: number, viewTop: number): boolean {
  return barTop < viewTop - 1;
}
