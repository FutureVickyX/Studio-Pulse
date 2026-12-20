/**
 * What happened in the project, newest first: status changes, completed tasks, milestones,
 * deliverables, links and client reports. Low-noise by design: text edits, reorders and checklist
 * ticks are not recorded, and events carry titles only (no note content, no tracked time).
 * Every member of the workspace reads it; only the database writes it.
 */

import { useRef, useState } from 'react';
import { Button, Card, EmptyState } from '@studio-pulse/ui';

import type { Project } from '../../lib/model';
import { PAGE_ROWS } from '../../lib/api';
import { describeActivity } from '../../lib/projectModel';
import type { ProjectActivity } from '../../lib/projectModel';
import { formatDay, formatWhen } from '../../lib/format';
import { Avatar, LoadingRows, ProblemBanner } from '../../components/common';
import { useWorkspace } from '../../app/workspace';
import { useProjectActivity } from '../../app/projectData';
import { activityPage } from './planEdit';

const STEP = 50;

export function ActivityList({ events }: { events: readonly ProjectActivity[] }) {
  const { memberName } = useWorkspace();
  return (
    <ol className="web-activity">
      {events.map((event) => {
        const actor = event.actor_id ? memberName(event.actor_id) : 'Someone';
        return (
          <li key={event.id} className="web-activity__item">
            <Avatar name={actor} size={22} />
            <span className="web-activity__text">
              <span className="web-activity__actor">{actor}</span> {describeActivity(event, (d) => formatDay(d))}
            </span>
            <time className="web-activity__when" dateTime={event.created_at}>
              {formatWhen(event.created_at)}
            </time>
          </li>
        );
      })}
    </ol>
  );
}

export function ActivityTab({ project }: { project: Project }) {
  const [limit, setLimit] = useState(STEP);
  const activity = useProjectActivity(project.id, limit);
  // A larger limit is a new query: keep the shorter list, and the button (pending, so it keeps
  // focus), on screen while it loads.
  const last = useRef<ProjectActivity[] | undefined>(undefined);
  if (activity.data !== undefined) last.current = activity.data;
  const { events, waiting, more } = activityPage(activity.data, last.current, limit, PAGE_ROWS);

  return (
    <div className="web-stack">
      {activity.problem ? <ProblemBanner problem={activity.problem} onRetry={() => void activity.reload()} title="Couldn’t load the activity" /> : null}
      <Card title="Activity" description="Changes to the plan, deliverables, links and client reports. Edits to text and checklists aren’t listed.">
        {events === undefined ? (
          activity.problem ? null : <LoadingRows rows={5} label="Loading activity" />
        ) : events.length === 0 ? (
          <EmptyState compact title="Nothing has happened yet">Status changes, completed tasks, milestones and deliverables will show here.</EmptyState>
        ) : (
          <>
            <ActivityList events={events} />
            {more ? (
              <div className="web-activity__more">
                <Button
                  size="sm"
                  pending={waiting && activity.problem === null}
                  // After the larger page failed to load, the button asks for it again.
                  onClick={() => (waiting ? void activity.reload() : setLimit((n) => Math.min(PAGE_ROWS, n + STEP)))}
                >
                  Show older
                </Button>
              </div>
            ) : null}
          </>
        )}
      </Card>
    </div>
  );
}
