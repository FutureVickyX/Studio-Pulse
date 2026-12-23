/**
 * One project: its header (details, Edit, Archive, Delete) above tabs for the overview, tasks,
 * milestones, resource links, deliverables, time and analytics (Insights: the recorded time
 * attributed to it), activity and client reports. Each tab has its own address
 * (`#/projects/<id>/<tab>`).
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { StudioPulseClient } from '@studio-pulse/database';
import { addDays } from '@studio-pulse/time-engine';
import { Banner, Button, Card, EmptyState, IconChevronLeft, IconPencil, IconTrash, Tooltip } from '@studio-pulse/ui';

import * as api from '../lib/api';
import type { AnalyticsSummaryParams } from '../lib/api';
import {
  analyticsSummaryKey,
  applicationItems,
  browserStorage,
  createReportLabels,
  overlapClause,
  periodSeries,
  predictTeammatesVisible,
  readPreferences,
  reportTotals,
  reportingToday,
  selectTasks,
  splitReport,
  taskItems,
  upcomingDeadlines,
  writePreferences,
} from '../lib/analytics';
import type { ProjectInsightsRange, ReportBucket, ReportRow, TaskSelection } from '../lib/analytics';
import { ProblemError, isTimeZoneProblem, toReportProblem } from '../lib/errors';
import { canEditProject, canManageProjects, taskProgress } from '../lib/model';
import type { Project, Task } from '../lib/model';
import type { ProjectTab, Route } from '../lib/router';
import { useQuery } from '../lib/store';
import { TIME_ZONE, formatDay, formatRelative } from '../lib/format';
import { ConfirmDialog, LoadingRows, PageHeader, ProblemBanner, ProjectStatusBadge, useAction } from '../components/common';
import { notifyProblem, notifySuccess } from '../components/notices';
import { ProjectDialog } from '../components/ProjectForm';
import { useAttributedTime, useNotes, useProjects, useRefresh, useTasks, useWorkspace } from '../app/workspace';
import { useDeliverablePlan, useMilestonePlan, useReports, useResources } from '../app/projectData';

import { ProjectInsights, taskListItems } from './analytics';
import { ActivityTab } from './project/ActivityTab';
import { DeliverablesTab } from './project/DeliverablesTab';
import { MilestonesTab } from './project/MilestonesTab';
import { OverviewTab } from './project/OverviewTab';
import { ProjectTabs } from './project/common';
import { tabBarAboveView } from './project/planEdit';
import { ReportsTab } from './project/ReportsTab';
import { ResourcesTab } from './project/ResourcesTab';
import { TasksTab } from './project/TasksTab';

export function ProjectDetailView({ projectId, tab = 'overview' }: { projectId: string; tab?: ProjectTab }) {
  const { nav } = useWorkspace();
  const projects = useProjects();
  const project = projects.data?.find((p) => p.id === projectId);

  if (projects.data === undefined) {
    return (
      <div className="web-page">
        {projects.problem ? <ProblemBanner problem={projects.problem} onRetry={() => void projects.reload()} /> : <LoadingRows rows={6} />}
      </div>
    );
  }
  if (!project) {
    return (
      <div className="web-page">
        <Card>
          <EmptyState
            title="Project not found"
            action={
              <Button onClick={() => nav.navigate({ name: 'projects' })} icon={<IconChevronLeft size={14} />}>
                All projects
              </Button>
            }
          >
            It was deleted, or it belongs to a workspace you’re not a member of.
          </EmptyState>
        </Card>
      </div>
    );
  }
  return <ProjectDetail project={project} tab={tab} />;
}

function ProjectDetail({ project, tab }: { project: Project; tab: ProjectTab }) {
  const { client, workspace, user, memberName, nav } = useWorkspace();
  const refresh = useRefresh();
  const tasks = useTasks();
  const notes = useNotes();
  const time = useAttributedTime({ projectId: project.id });
  const milestones = useMilestonePlan(project.id);
  const deliverables = useDeliverablePlan(project.id);
  const resources = useResources(project.id);
  const reports = useReports(project.id);
  const action = useAction();
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<'archive' | 'delete' | null>(null);
  const tabBar = useRef<HTMLElement>(null);
  const shownTab = useRef(tab);

  // Switching tabs keeps the scroll position (Shell, `pageKey`), so a link low on the Overview
  // ("All activity") would open the next tab part-way down: bring the tab bar back when it is
  // above the scrolled area. Not on the first render, and not when it is in view. No animation,
  // and before paint, so the new tab is never seen part-way down first.
  useLayoutEffect(() => {
    if (shownTab.current === tab) return;
    shownTab.current = tab;
    const bar = tabBar.current;
    if (!bar) return;
    const viewTop = bar.closest('main')?.getBoundingClientRect().top ?? 0;
    if (tabBarAboveView(bar.getBoundingClientRect().top, viewTop)) bar.scrollIntoView({ block: 'start', inline: 'nearest' });
  }, [tab]);

  const editable = canEditProject(project, workspace.role, user.id);
  // The Delete guard (the database's: projects_guard_delete) refuses a project with any work in
  // it; the button says so up front. The raw time rows feed only this check; Insights shows the report.
  const hasWork =
    (tasks.data ?? []).some((t) => t.project_id === project.id) ||
    (notes.data ?? []).some((n) => n.project_id === project.id) ||
    (time.data ?? []).length > 0 ||
    (milestones.data?.milestones.length ?? 0) > 0 ||
    (deliverables.data?.deliverables.length ?? 0) > 0 ||
    (resources.data?.length ?? 0) > 0 ||
    (reports.data?.length ?? 0) > 0;
  const archived = project.status === 'archived';

  async function setArchived(next: boolean): Promise<boolean> {
    // No success message for run(): a version-checked update resolves with a conflict too.
    const result = await action.run(() =>
      api.updateProject(client, project.id, project.version, { status: next ? 'archived' : 'active' }),
    );
    refresh('projects');
    if (result?.status === 'conflict') {
      notifyProblem({ kind: 'conflict', message: 'Someone changed this project meanwhile. Review it and try again.' });
      return false;
    }
    if (result?.status !== 'saved') return false;
    notifySuccess(next ? 'Project archived. Everything in it is kept.' : 'Project restored.');
    return true;
  }

  async function remove(): Promise<boolean> {
    const done = await action.run(() => api.deleteProject(client, project.id), 'Project deleted.', 'Couldn’t delete:');
    if (done === undefined) return false;
    refresh('projects');
    nav.navigate({ name: 'projects' });
    return true;
  }

  return (
    <div className="web-page">
      <Button
        variant="ghost"
        size="sm"
        className="web-back"
        icon={<IconChevronLeft size={14} />}
        onClick={() => nav.navigate({ name: 'projects' })}
      >
        Projects
      </Button>
      <PageHeader
        titleCase="content"
        title={
          <span className="web-title-with-badge">
            {project.name}
            <ProjectStatusBadge status={project.status} />
          </span>
        }
        subtitle={[
          project.lead_id ? `Lead: ${memberName(project.lead_id)}` : 'No lead',
          project.start_date ? `Starts ${formatDay(project.start_date)}` : null,
          project.due_date ? `Due ${formatDay(project.due_date)}` : null,
          `Updated ${formatRelative(project.updated_at)}`,
        ]
          .filter(Boolean)
          .join(' · ')}
        actions={
          editable ? (
            <>
              <Button icon={<IconPencil size={14} />} onClick={() => setEditing(true)}>
                Edit
              </Button>
              {archived ? (
                <Button onClick={() => void setArchived(false)} pending={action.pending}>
                  Restore
                </Button>
              ) : (
                <Button onClick={() => setConfirm('archive')}>Archive</Button>
              )}
              {canManageProjects(workspace.role) ? (
                hasWork ? (
                  <Tooltip content="Projects with tasks, notes, time, milestones, deliverables, links or reports can only be archived">
                    <Button variant="ghost" icon={<IconTrash size={14} />} disabled>
                      Delete
                    </Button>
                  </Tooltip>
                ) : (
                  <Button variant="ghost" icon={<IconTrash size={14} />} onClick={() => setConfirm('delete')}>
                    Delete
                  </Button>
                )
              ) : null}
            </>
          ) : undefined
        }
      />

      {archived ? (
        <Banner tone="neutral" title="Archived">
          This project is archived and read-only: its tasks, notes, time, milestones, deliverables and links are kept, and it takes no new time. Published
          client reports and their share links keep working.
        </Banner>
      ) : null}
      {project.description ? <p className="web-description">{project.description}</p> : null}

      <ProjectTabs ref={tabBar} projectId={project.id} tab={tab} />
      <div className="web-tab-panel">
        <ProjectTabPanel project={project} tab={tab} />
      </div>

      {editing ? <ProjectDialog open onClose={() => setEditing(false)} project={project} /> : null}
      <ConfirmDialog
        open={confirm === 'archive'}
        title={`Archive “${project.name}”?`}
        confirmLabel="Archive"
        onClose={() => setConfirm(null)}
        onConfirm={() => setArchived(true)}
      >
        <p className="web-dialog-text">
          Its tasks, notes, tracked time, milestones, deliverables and links are kept and stay visible, read-only. Published client reports and active share links
          keep working; revoke a link to stop it. You can restore the project at any time.
        </p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === 'delete'}
        title={`Delete “${project.name}”?`}
        confirmLabel="Delete project"
        danger
        onClose={() => setConfirm(null)}
        onConfirm={remove}
      >
        <p className="web-dialog-text">The project has no tasks, notes, time or plan, so nothing else is affected. This can’t be undone.</p>
      </ConfirmDialog>
    </div>
  );
}

function ProjectTabPanel({ project, tab }: { project: Project; tab: ProjectTab }) {
  switch (tab) {
    case 'overview':
      return <OverviewTab project={project} />;
    case 'tasks':
      return <TasksTab project={project} />;
    case 'milestones':
      return <MilestonesTab project={project} />;
    case 'resources':
      return <ResourcesTab project={project} />;
    case 'deliverables':
      return <DeliverablesTab project={project} />;
    case 'time':
      return <ProjectInsightsSection project={project} />;
    case 'activity':
      return <ActivityTab project={project} />;
    case 'reports':
      return <ReportsTab project={project} />;
  }
}

// ---------------------------------------------------------------------------------------------
// Insights: the recorded time attributed to this project, and where its tasks stand
// ---------------------------------------------------------------------------------------------

/** All time by month, the last 90 days by ISO week, the last 30 days by day (today included). */
function insightsWindow(range: ProjectInsightsRange, today: string): { fromDay: string | null; bucket: ReportBucket } {
  switch (range) {
    case 'all':
      return { fromDay: null, bucket: 'month' };
    case 'last90':
      return { fromDay: addDays(today, -89), bucket: 'week' };
    case 'last30':
      return { fromDay: addDays(today, -29), bucket: 'day' };
  }
}

/** The report, with anything thrown on the way (not only the function's own errors) explained. */
async function loadReport(client: StudioPulseClient, params: AnalyticsSummaryParams): Promise<ReportRow[]> {
  try {
    return await api.analyticsSummary(client, params);
  } catch (error) {
    throw error instanceof ProblemError ? error : new ProblemError(toReportProblem(error));
  }
}

/** Earliest due date first, tasks without one last, then by title. */
function byDueThenTitle(a: Pick<Task, 'due_date' | 'title'>, b: Pick<Task, 'due_date' | 'title'>): number {
  if (a.due_date !== b.due_date) {
    if (a.due_date === null) return 1;
    if (b.due_date === null) return -1;
    return a.due_date < b.due_date ? -1 : 1;
  }
  return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
}

/**
 * The data behind `ProjectInsights`: `analytics_time_summary` for this project (everyone whose
 * time the viewer's row-level security lets them read) and the cached task list. The range is
 * remembered with the Analytics preferences in this browser; days follow the reporting zone
 * saved there, or the browser's.
 */
function ProjectInsightsSection({ project }: { project: Project }) {
  const { client, workspace, user, members } = useWorkspace();
  const tasks = useTasks();
  const projects = useProjects();

  const [saved] = useState(() => readPreferences(browserStorage(), user.id, workspace.id));
  const [range, setRange] = useState<ProjectInsightsRange>(saved.projectInsightsRange);
  const changeRange = useCallback(
    (next: ProjectInsightsRange) => {
      setRange(next);
      // Read again before writing: the Analytics page may have saved other fields since this page opened.
      const storage = browserStorage();
      writePreferences(storage, user.id, workspace.id, { ...readPreferences(storage, user.id, workspace.id), projectInsightsRange: next });
    },
    [user.id, workspace.id],
  );

  // A zone this database does not know ("unknown time zone"): count days in UTC on this page.
  const preferredZone = saved.timeZone ?? TIME_ZONE;
  const [refusedZone, setRefusedZone] = useState<string | null>(null);
  const timeZone = refusedZone === preferredZone ? 'UTC' : preferredZone;

  const today = reportingToday(Date.now(), timeZone);
  const { fromDay, bucket } = insightsWindow(range, today);
  const params = useMemo<AnalyticsSummaryParams>(
    () => ({ workspaceId: workspace.id, fromDay, toDay: today, timeZone, bucket, projectId: project.id }),
    [workspace.id, fromDay, today, timeZone, bucket, project.id],
  );
  const report = useQuery(analyticsSummaryKey(params), () => loadReport(client, params));

  const zoneRefused = report.problem !== null && timeZone !== 'UTC' && isTimeZoneProblem(report.problem);
  useEffect(() => {
    if (zoneRefused) setRefusedZone(timeZone);
  }, [zoneRefused, timeZone]);
  const problem = zoneRefused ? null : report.problem;

  const parts = useMemo(() => (report.data ? splitReport(report.data) : null), [report.data]);
  const totals = useMemo(() => (parts ? reportTotals(parts.total) : null), [parts]);
  const points = useMemo(
    () => (parts ? periodSeries(parts.periods, { fromDay, toDay: today, bucket }) : []),
    [parts, fromDay, today, bucket],
  );
  const applications = useMemo(() => (parts ? applicationItems(parts.applications) : []), [parts]);
  const labels = useMemo(
    () => createReportLabels({ projects: projects.data ?? [], tasks: tasks.data ?? [], members }),
    [projects.data, tasks.data, members],
  );
  const taskTime = useMemo(() => (parts ? taskItems(parts.tasks, labels) : []), [parts, labels]);

  // Tasks: current status from the cached list, archived ones left out; overdue against the reporting zone's today.
  const selection = useMemo<TaskSelection>(() => ({ projectFilter: { kind: 'project', id: project.id }, assigneeId: null }), [project.id]);
  const route = useMemo<Route>(() => ({ name: 'project', id: project.id, tab: 'time' }), [project.id]);
  const projectTasks = useMemo(() => selectTasks(tasks.data ?? [], selection), [tasks.data, selection]);
  const progress = useMemo(() => taskProgress(projectTasks), [projectTasks]);
  const awaitingReview = useMemo(
    () => taskListItems(projectTasks.filter((task) => task.status === 'in_review').sort(byDueThenTitle), null, route),
    [projectTasks, route],
  );
  const overdue = useMemo(
    () =>
      taskListItems(
        upcomingDeadlines(tasks.data ?? [], { ...selection, today }).filter((task) => task.due_date !== null && task.due_date < today),
        null,
        route,
      ),
    [tasks.data, selection, today, route],
  );

  // Until the task list arrives the report's task rows have no titles: keep the skeleton rather than show "Unknown task".
  const titlesPending = tasks.data === undefined && tasks.problem === null;
  const loading = report.data === undefined ? report.loading || problem === null : titlesPending;
  const teammatesVisible = totals?.teammatesVisible ?? predictTeammatesVisible(workspace);

  const footnote = [
    teammatesVisible
      ? 'Includes the time of everyone whose entries you can see.'
      : workspace.timeEntryVisibility === 'admins'
        ? 'Shows your own time. Owners and admins can see members’ time in this workspace, including yours.'
        : 'Shows your own time. Teammates’ time stays private unless the workspace owner shares it with admins.',
    'Active time excludes idle periods.',
    totals ? `Overlapping time from several devices is counted once${overlapClause(totals.overlapMs)}.` : null,
    timeZone !== preferredZone
      ? `Days are counted in UTC: this database doesn’t know the time zone ${preferredZone}.`
      : timeZone !== TIME_ZONE
        ? `Days follow the reporting time zone saved in Analytics (${timeZone}).`
        : null,
  ]
    .filter((sentence): sentence is string => sentence !== null)
    .join(' ');

  return (
    <ProjectInsights
      range={range}
      onRangeChange={changeRange}
      teammatesVisible={teammatesVisible}
      loading={loading}
      stale={report.data !== undefined && report.loading}
      problem={problem}
      onRetry={() => void report.reload()}
      totals={totals}
      points={points}
      bucket={bucket}
      today={today}
      applications={applications}
      taskTime={taskTime}
      tasks={{ loading: titlesPending, problem: tasks.problem, onRetry: () => void tasks.reload() }}
      tasksDone={progress.done}
      tasksTotal={progress.total}
      awaitingReview={awaitingReview}
      overdue={overdue}
      footnote={footnote}
    />
  );
}
