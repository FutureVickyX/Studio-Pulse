/** The first page of every application's sessions, in as few requests as possible. */

import type { StudioPulseClient } from '@studio-pulse/database';

import type { ApplicationItem } from '../../lib/analytics';
import { listMySessions } from '../../lib/api';
import type { MySession, MySessionsQuery } from '../../lib/api';

import { SESSIONS_PER_PAGE } from './models';

/** One request: often every session of the range. */
const RECENT = 200;
/** One more than a page holds, which tells whether there are others. */
const FIRST_PAGE = SESSIONS_PER_PAGE + 1;
const AT_ONCE = 3;

/**
 * The newest sessions of each application: when each was last used, and the first page of its
 * sessions. The newest sessions of all come first, in one request; only applications with too few
 * among them are asked for one by one.
 *
 * `reported` are the report's applications. It leaves out a session that ran entirely under another
 * device's, so applications found only among the sessions are added, and where its count wouldn't
 * fill a page the sessions are read to be counted (up to `RECENT`).
 */
export async function newestSessions(
  client: StudioPulseClient,
  query: MySessionsQuery,
  reported: readonly Pick<ApplicationItem, 'applicationId' | 'sessions'>[],
): Promise<ReadonlyMap<string, readonly MySession[]>> {
  const counted = new Map(reported.map((application) => [application.applicationId, application.sessions]));
  const enough = (applicationId: string) => ((counted.get(applicationId) ?? 0) < FIRST_PAGE ? RECENT : FIRST_PAGE);
  const newest = new Map<string, readonly MySession[]>();
  const toRead: string[] = [];
  /** Takes what a request found of `applicationIds`; a request that wasn't filled found everything. */
  const take = (found: readonly MySession[], applicationIds: Iterable<string>) => {
    for (const applicationId of applicationIds) {
      const own = found.filter((session) => session.application_id === applicationId);
      if (found.length < RECENT) newest.set(applicationId, own);
      else if (own.length >= enough(applicationId)) newest.set(applicationId, own.slice(0, enough(applicationId)));
      else toRead.push(applicationId);
    }
  };

  let found = await listMySessions(client, { ...query, limit: RECENT });
  const known = new Set([...counted.keys(), ...found.map((session) => session.application_id)]);
  take(found, known);
  while (found.length === RECENT) {
    found = await listMySessions(client, { ...query, exceptApplicationIds: [...known], limit: RECENT });
    const others = new Set(found.map((session) => session.application_id));
    take(found, others);
    for (const applicationId of others) known.add(applicationId);
  }

  const queue = toRead.values();
  const readNext = async () => {
    for (const applicationId of queue) {
      newest.set(applicationId, await listMySessions(client, { ...query, applicationId, limit: enough(applicationId) }));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, readNext));
  return newest;
}
