import { addDays } from '@studio-pulse/time-engine';

import { createCalendarApi } from './google';
import type { CalendarApi, CalendarEvent } from './google';
import { ProviderError, describeFailure, drain, inParallel, rpc } from './services';
import type { Services } from './services';
import { subjectHash } from './slackMessages';
import { ConnectionError, useConnection } from './tokens';

const PARALLEL_CALENDARS = 4;
/** Google allows about ten requests a second for one person. */
const PARALLEL_EVENTS = 4;
const BATCH = 50;

interface CalendarClaim {
  connectionId: string;
  token: string;
  workspaceName: string;
  calendarId: string | null;
  verify: boolean;
  timeZone: string | null;
}

interface PlannedWrite {
  kind: 'task' | 'milestone';
  id: string;
  title: string;
  projectId: string | null;
  projectName: string | null;
  day: string;
  hash: string;
  generation: number;
  /** False also when an earlier run may have added it: inserting then answers `conflict`. */
  exists: boolean;
}

interface Plan {
  write: PlannedWrite[];
  remove: { kind: 'task' | 'milestone'; id: string; generation: number }[];
}

/**
 * The same row always gives the same ID, so a repeated insert is refused by Google instead of
 * adding a second event. IDs use only a–v and 0–9, as Google requires.
 */
export function calendarEventId(item: { kind: 'task' | 'milestone'; id: string; generation: number }): string {
  return `sp${item.kind === 'task' ? 't' : 'm'}${item.id.replace(/-/g, '')}g${item.generation}`;
}

/** Google shows a description as HTML, so a project's name must not be able to add a link of its own. */
const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function toEvent(webUrl: string, item: PlannedWrite): CalendarEvent {
  const url = webUrl + subjectHash(item.kind, item.id, item.projectId);
  return {
    id: calendarEventId(item),
    title: item.kind === 'milestone' ? `Milestone: ${item.title}` : item.title,
    description: item.projectName ? `${escapeHtml(item.projectName)}\n${url}` : url,
    day: item.day,
    nextDay: addDays(item.day, 1),
    url,
    source: `${item.kind}:${item.id}`,
  };
}

const isMissing = (error: unknown) => error instanceof ProviderError && error.reason === 'not_found';

class CalendarMissing extends Error {}

export interface CalendarCounts {
  written: number;
  removed: number;
  /** Events Google wouldn't take as they are. */
  refused: number;
  /** Calendars whose sync ended early. */
  failed: number;
}

/** Brings one member's calendar up to date. Returns whether work is left for the next run. */
async function syncCalendar(services: Services, claim: CalendarClaim, api: CalendarApi, counts: CalendarCounts, deadline: number): Promise<boolean> {
  const owner = { p_connection: claim.connectionId, p_token: claim.token };
  const setCalendar = async (calendarId: string | null) => {
    const save = () => rpc(services.client, 'set_sync_calendar', { ...owner, p_calendar: calendarId });
    // Forgetting a calendar that was just made would leave an empty one behind.
    await save().catch(save).catch(save);
  };
  const record = (item: { kind: string; id: string; generation: number }, hash: string | null, refused = false) =>
    rpc(services.client, 'record_calendar_event', {
      ...owner,
      p_kind: item.kind,
      p_id: item.id,
      p_generation: item.generation,
      p_hash: hash,
      p_refused: refused,
    });

  let { calendarId } = claim;
  let replaced = false;
  if (calendarId && claim.verify) {
    const there = await api.exists(calendarId);
    await setCalendar(there ? calendarId : null);
    if (!there) calendarId = null;
  }

  for (;;) {
    const plan = (await rpc(services.client, 'calendar_sync_plan', { ...owner, p_limit: BATCH })) as unknown as Plan;
    if (plan.write.length === 0 && plan.remove.length === 0) return false;
    if (services.now() > deadline) return true;
    if (!calendarId) {
      calendarId = await api.create(`Studio Pulse – ${claim.workspaceName}`, claim.timeZone ?? 'UTC');
      await setCalendar(calendarId);
    }
    const calendar = calendarId;
    let progress = 0;
    let refused: unknown;
    let stopped: unknown;
    const attempt = async (work: () => Promise<void>) => {
      if (stopped || services.now() > deadline) return;
      try {
        await work();
        progress += 1;
      } catch (error) {
        // What can't succeed for one event must not hold up the others. Anything else ends the round.
        if (error instanceof ProviderError && error.reason === 'rejected') refused = error;
        else stopped ??= error;
      }
    };

    await inParallel(plan.write, PARALLEL_EVENTS, (item) =>
      attempt(async () => {
        const event = toEvent(services.config.webUrl, item);
        try {
          if (item.exists) {
            await api.updateEvent(calendar, event);
          } else {
            try {
              await api.insertEvent(calendar, event);
            } catch (error) {
              if (isMissing(error)) throw new CalendarMissing();
              if (!(error instanceof ProviderError && error.reason === 'conflict')) throw error;
              // An earlier run added it and couldn't record that.
              await api.updateEvent(calendar, event);
            }
          }
        } catch (error) {
          if (error instanceof ProviderError && error.code === 'invalid_request') {
            // It would be refused again every minute, so it waits until the item changes.
            await record(item, item.hash, true);
            counts.refused += 1;
            return;
          }
          if (!isMissing(error)) throw error;
          // Deleted in Google. That ID is used up; the next round adds the event under a new one.
          await record(item, null);
          return;
        }
        await record(item, item.hash);
        counts.written += 1;
      }),
    );
    await inParallel(plan.remove, PARALLEL_EVENTS, (item) =>
      attempt(async () => {
        await api.deleteEvent(calendar, calendarEventId(item));
        await record(item, null);
        counts.removed += 1;
      }),
    );

    if (stopped instanceof CalendarMissing) {
      // The member deleted the calendar. Make it again, once.
      if (replaced) throw new ProviderError('retry', 'calendar_missing');
      replaced = true;
      await setCalendar(null);
      calendarId = null;
      continue;
    }
    if (stopped) throw stopped;
    if (services.now() > deadline) return true;
    if (progress === 0) throw refused ?? new ProviderError('retry', 'no_progress');
  }
}

export async function syncCalendars(services: Services, deadline: number): Promise<CalendarCounts> {
  const counts: CalendarCounts = { written: 0, removed: 0, refused: 0, failed: 0 };
  const due = async (free: number) =>
    (await rpc(services.client, 'claim_calendar_syncs', { p_limit: free })) as unknown as CalendarClaim[];
  await drain(PARALLEL_CALENDARS, () => services.now() <= deadline, due, async (claim) => {
    const api = createCalendarApi(services.fetch, services.now, useConnection(services, claim.connectionId));
    let more = false;
    let failure: { code: string; retryAfter: number | null } | null = null;
    try {
      more = await syncCalendar(services, claim, api, counts, deadline);
    } catch (error) {
      failure = error instanceof ConnectionError ? { code: 'needs_reconnect', retryAfter: null } : describeFailure(error);
      counts.failed += 1;
    }
    // Lost when the member reconnected meanwhile; the claim then ends by itself.
    await rpc(services.client, 'finish_calendar_sync', {
      p_connection: claim.connectionId,
      p_token: claim.token,
      p_error: failure?.code ?? null,
      p_retry_after: failure?.retryAfter ?? null,
      p_more: more,
    }).catch(() => undefined);
  });
  return counts;
}
