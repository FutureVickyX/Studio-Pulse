/** The first page of every application's sessions, in as few requests as possible. */

import type { StudioPulseClient } from '@studio-pulse/database';

import { listMySessions } from '../../lib/api';
import type { MySession, MySessionsQuery } from '../../lib/api';

import { SESSIONS_PER_PAGE } from './models';

/** The first request: often every session of the range. */
const RECENT = 200;
const AT_ONCE = 3;

/**
 * The newest sessions of each application: when each was last used, and the first page of its
 * sessions. One more than a page holds, which tells whether there are others. The newest sessions of
 * all come first, in one request; only applications with too few among them are asked for one by one.
 * `reported` are the report's applications; those found only among the sessions are added.
 */
export async function newestSessions(
  client: StudioPulseClient,
  query: MySessionsQuery,
  reported: readonly string[],
): Promise<ReadonlyMap<string, readonly MySession[]>> {
  const limit = SESSIONS_PER_PAGE + 1;
  const recent = await listMySessions(client, { ...query, limit: RECENT });
  const applicationIds = [...new Set([...reported, ...recent.map((session) => session.application_id)])];
  const newest = new Map<string, readonly MySession[]>();
  for (const applicationId of applicationIds) {
    const own = recent.filter((session) => session.application_id === applicationId).slice(0, limit);
    if (recent.length < RECENT || own.length === limit) newest.set(applicationId, own);
  }
  const queue = applicationIds.filter((applicationId) => !newest.has(applicationId)).values();
  const readNext = async () => {
    for (const applicationId of queue) {
      newest.set(applicationId, await listMySessions(client, { ...query, applicationId, limit }));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, readNext));
  return newest;
}
