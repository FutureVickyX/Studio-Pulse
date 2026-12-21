/**
 * A project at a glance: where it stands (status, task progress, current milestone, next
 * deadline), who is responsible for what, the latest activity, notes and links. Everything is
 * counted from the rows the other tabs show; nothing here is stored.
 */

import { Badge, Button, Card, EmptyState, IconNotes, IconPlus } from '@studio-pulse/ui';

import * as api from '../../lib/api';
import { PROJECT_STATUS_LABEL, filterNotes, noteTitle, taskProgress } from '../../lib/model';
import type { Project } from '../../lib/model';
import { RESOURCE_KIND_LABEL, currentMilestone, deadlines, milestoneProgress, responsiblePeople, urlHost } from '../../lib/projectModel';
import type { Deadline } from '../../lib/projectModel';
import { formatDay, formatRelative, todayKey } from '../../lib/format';
import { Avatar, LoadingRows, ProblemBanner, useAction, useDraftId } from '../../components/common';
import { cacheCreatedNote, useNotes, useRefresh, useTasks, useWorkspace } from '../../app/workspace';
import { useDeliverablePlan, useMilestonePlan, useProjectActivity, useResources } from '../../app/projectData';
import { ActivityList } from './ActivityTab';
import { ExternalLink, MilestoneStatusBadge, ProgressBar, TabLink } from './common';

/** The same query (and cache entry) as the Activity tab's first page. */
const ACTIVITY_PAGE = 50;
const RECENT = 6;

const DEADLINE_KIND: Readonly<Record<Deadline['kind'], string>> = {
  milestone: 'Milestone',
  deliverable: 'Deliverable',
  task: 'Task',
  project: 'Project due',
};

export function OverviewTab({ project }: { project: Project }) {
  const { memberName, user } = useWorkspace();
  const tasks = useTasks();
  const milestones = useMilestonePlan(project.id);
  const deliverables = useDeliverablePlan(project.id);
  const resources = useResources(project.id);
  const activity = useProjectActivity(project.id, ACTIVITY_PAGE);
  const today = todayKey();

  const projectTasks = (tasks.data ?? []).filter((t) => t.project_id === project.id);
  const progress = taskProgress(projectTasks);
  const milestoneRows = milestones.data?.milestones ?? [];
  const deliverableRows = deliverables.data?.deliverables ?? [];
  const current = currentMilestone(milestoneRows);
  const currentProgress = current ? milestoneProgress(current.id, milestones.data?.taskLinks ?? [], projectTasks, deliverableRows) : null;
  const planLoaded = milestones.data !== undefined && deliverables.data !== undefined && tasks.data !== undefined;
  const { next, overdue } = deadlines({ project, milestones: milestoneRows, deliverables: deliverableRows, tasks: projectTasks }, today);
  const people = responsiblePeople(project, milestoneRows, deliverableRows);
  const openDeliverables = deliverableRows.filter((d) => d.archived_at === null && d.status !== 'delivered').length;
  const problem = milestones.problem ?? deliverables.problem ?? tasks.problem;

  return (
    <div className="web-stack">
      {problem ? (
        <ProblemBanner
          problem={problem}
          onRetry={() => {
            void milestones.reload();
            void deliverables.reload();
            void tasks.reload();
          }}
          title="Couldn’t load everything"
        />
      ) : null}
      <section className="web-summary web-summary--project" aria-label="Where the project stands">
        <div className="web-tile">
          <span className="web-tile__label">Status</span>
          <span className="web-tile__value web-tile__value--text">{PROJECT_STATUS_LABEL[project.status]}</span>
          <span className="web-muted">{project.due_date ? `Due ${formatDay(project.due_date)}` : 'No due date'}</span>
        </div>
        <div className="web-tile">
          <span className="web-tile__label">Tasks</span>
          <span className="web-tile__value">{tasks.data === undefined ? '…' : `${progress.done}/${progress.total}`}</span>
          <ProgressBar progress={progress} label="Tasks done" />
          {progress.total === 0 && tasks.data !== undefined ? <span className="web-muted">No tasks yet</span> : null}
        </div>
        <div className="web-tile">
          <span className="web-tile__label">Current milestone</span>
          {!planLoaded ? (
            <span className="web-tile__value">…</span>
          ) : current ? (
            <>
              <span className="web-tile__value web-tile__value--text" title={current.title}>
                {current.title}
              </span>
              <span className="web-muted">
                {[current.target_date ? `Target ${formatDay(current.target_date)}` : null, currentProgress && currentProgress.total > 0 ? `${currentProgress.done}/${currentProgress.total} done` : null]
                  .filter(Boolean)
                  .join(' · ') || 'Nothing linked yet'}
              </span>
            </>
          ) : (
            <span className="web-muted">{milestoneRows.some((m) => m.archived_at === null) ? 'All milestones completed' : 'No milestones planned'}</span>
          )}
        </div>
        <div className="web-tile">
          <span className="web-tile__label">Next deadline</span>
          {!planLoaded ? (
            <span className="web-tile__value">…</span>
          ) : next ? (
            <>
              <span className="web-tile__value web-tile__value--text">{formatDay(next.date)}</span>
              <span className="web-muted" title={next.title}>{`${DEADLINE_KIND[next.kind]}: ${next.title}`}</span>
            </>
          ) : (
            <span className="web-muted">Nothing scheduled</span>
          )}
          {planLoaded && overdue > 0 ? <span className="web-tile__alert">{`${overdue} past due`}</span> : null}
        </div>
      </section>

      <div className="web-grid-2 web-grid-2--split">
        <div className="web-stack">
          <Card title="Responsible" description={openDeliverables > 0 ? `${openDeliverables} deliverable${openDeliverables === 1 ? '' : 's'} not delivered yet` : undefined}>
            {people.length === 0 ? (
              <EmptyState compact title="No one assigned">Choose a project lead, and a responsible member for milestones and deliverables.</EmptyState>
            ) : (
              <ul className="web-people">
                {people.map((person) => (
                  <li key={person.userId} className="web-people__item">
                    <Avatar name={memberName(person.userId)} size={24} />
                    <span className="web-row__main">
                      <span className="web-row__title">{person.userId === user.id ? `${memberName(person.userId)} (you)` : memberName(person.userId)}</span>
                      <span className="web-row__sub">
                        {[
                          person.lead ? 'Project lead' : null,
                          person.milestones > 0 ? `${person.milestones} milestone${person.milestones === 1 ? '' : 's'}` : null,
                          person.deliverables > 0 ? `${person.deliverables} deliverable${person.deliverables === 1 ? '' : 's'}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Recent activity" actions={<TabLink projectId={project.id} tab="activity">All activity</TabLink>}>
            {activity.problem ? <ProblemBanner problem={activity.problem} onRetry={() => void activity.reload()} /> : null}
            {activity.data === undefined ? (
              activity.problem ? null : <LoadingRows rows={3} label="Loading activity" />
            ) : activity.data.length === 0 ? (
              <p className="web-muted">Nothing has happened yet.</p>
            ) : (
              <ActivityList events={activity.data.slice(0, RECENT)} />
            )}
          </Card>
        </div>

        <div className="web-stack">
          {current ? (
            <Card title="Milestones" actions={<TabLink projectId={project.id} tab="milestones">Plan</TabLink>}>
              <ul className="web-rows web-rows--compact">
                {milestoneRows
                  .filter((m) => m.archived_at === null && m.status !== 'completed')
                  .slice(0, 4)
                  .map((m) => (
                    <li key={m.id} className="web-row web-row--static">
                      <span className="web-row__main">
                        <span className="web-row__title">{m.title}</span>
                        <span className="web-row__sub">{m.target_date ? `Target ${formatDay(m.target_date)}` : 'No target date'}</span>
                      </span>
                      <span className="web-row__aside">
                        <MilestoneStatusBadge status={m.status} />
                      </span>
                    </li>
                  ))}
              </ul>
            </Card>
          ) : null}
          <NotesCard project={project} />
          <Card title="Links" actions={<TabLink projectId={project.id} tab="resources">All links</TabLink>}>
            {resources.problem ? <ProblemBanner problem={resources.problem} onRetry={() => void resources.reload()} /> : null}
            {resources.data === undefined ? (
              resources.problem ? null : <LoadingRows rows={2} label="Loading links" />
            ) : resources.data.length === 0 ? (
              <p className="web-muted">No links yet.</p>
            ) : (
              <ul className="web-rows web-rows--compact">
                {resources.data.slice(0, 5).map((resource) => (
                  <li key={resource.id} className="web-row web-row--static">
                    <span className="web-row__main">
                      <ExternalLink url={resource.url} className="web-resource__title">
                        {resource.title}
                      </ExternalLink>
                      <span className="web-row__sub">{urlHost(resource.url)}</span>
                    </span>
                    <span className="web-row__aside">
                      <Badge tone="subtle">{RESOURCE_KIND_LABEL[resource.kind]}</Badge>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

/** The project's latest notes the viewer can read (shared ones and their own private ones). */
function NotesCard({ project }: { project: Project }) {
  const { client, workspace, user, nav } = useWorkspace();
  const refresh = useRefresh();
  const notes = useNotes();
  const action = useAction();
  const draftId = useDraftId();
  const projectNotes = filterNotes(notes.data ?? [], { scope: 'all', projectId: project.id, search: '', archived: false }, user.id);

  async function newNote() {
    const note = await action.run(
      () => api.createNote(client, { workspace_id: workspace.id, title: '', body: '', visibility: 'workspace', project_id: project.id }, user.id, draftId.id()),
      undefined,
      'Couldn’t create the note:',
    );
    if (!note) return;
    draftId.done();
    cacheCreatedNote(workspace.id, note);
    refresh('notes');
    nav.navigate({ name: 'notes', id: note.id });
  }

  return (
    <Card
      title="Latest notes"
      actions={
        <Button size="sm" icon={<IconPlus size={14} />} onClick={() => void newNote()} disabled={action.pending}>
          New note
        </Button>
      }
    >
      {notes.problem ? <ProblemBanner problem={notes.problem} onRetry={() => void notes.reload()} /> : null}
      {notes.data === undefined ? (
        notes.problem ? null : <LoadingRows rows={2} />
      ) : projectNotes.length === 0 ? (
        <EmptyState compact icon={<IconNotes size={18} />} title="No notes for this project" />
      ) : (
        <ul className="web-rows">
          {projectNotes.slice(0, 5).map((note) => (
            <li key={note.id}>
              <button type="button" className="web-row" onClick={() => nav.navigate({ name: 'notes', id: note.id })}>
                <span className="web-row__main">
                  <span className="web-row__title">{noteTitle(note)}</span>
                </span>
                <span className="web-row__aside">
                  {note.visibility === 'private' ? 'Private' : 'Shared'} · {formatRelative(note.updated_at)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
