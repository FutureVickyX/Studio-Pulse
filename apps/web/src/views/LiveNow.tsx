import { useEffect, useRef } from 'react';
import { Card, StatusDot } from '@studio-pulse/ui';

import { useLive } from '../app/live';
import { keys, useWorkspace } from '../app/workspace';
import { Avatar } from '../components/common';
import { formatClock, formatDuration } from '../lib/format';
import { invalidate } from '../lib/store';

/** Who is working in what, counting each second. Nothing is shown while nothing is being recorded. */
export function LiveNow() {
  const { user, workspace, members, memberName } = useWorkspace();
  const known = (id: string) => members.some((member) => member.userId === id);
  const people = useLive().map((interval) => ({
    ...interval, me: interval.userId === user.id, name: known(interval.userId) ? memberName(interval.userId) : 'Teammate',
  }));

  // Somebody who joined since the list of members was read. Asked for once each.
  const asked = useRef(new Set<string>());
  const stranger = members.length > 0 ? people.find(({ userId }) => !known(userId) && !asked.current.has(userId))?.userId : undefined;
  useEffect(() => {
    if (!stranger) return;
    asked.current.add(stranger);
    invalidate(keys.members(workspace.id));
  }, [stranger, workspace.id]);

  if (people.length === 0) return null;
  people.sort((a, b) => Number(b.me) - Number(a.me) || a.name.localeCompare(b.name) || a.startedAt.localeCompare(b.startedAt));
  return (
    <Card title="Right now" headingLevel={2}>
      <ul className="web-rows web-rows--compact">
        {people.map((person) => (
          <li key={`${person.userId}:${person.deviceId}`} className="web-row web-row--static">
            <span className="web-live__who">
              <Avatar name={person.name} size={28} />
              <span className="web-row__main">
                <span className="web-row__title">{person.me ? 'You' : person.name}</span>
                <span className="web-row__sub">{person.applicationName} · {person.idle ? 'idle since' : 'since'} {formatClock(person.startedAt)}</span>
              </span>
            </span>
            <span className="web-live__time">
              <StatusDot tone={person.idle ? 'idle' : 'tracking'} />
              {formatDuration(person.elapsedMs, 'clock')}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
