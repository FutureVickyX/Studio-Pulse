/** A project's tasks (the card that used to sit on the project page), with progress and a quick add. */

import { useState } from 'react';
import { Button, Card, EmptyState, IconPlus, IconTasks, SegmentedControl } from '@studio-pulse/ui';

import { filterTasks, sortTasks, taskProgress } from '../../lib/model';
import type { Project } from '../../lib/model';
import { todayKey } from '../../lib/format';
import { LoadingRows, ProblemBanner } from '../../components/common';
import { NewTaskDialog } from '../../components/TaskForm';
import { TaskRow } from '../../components/TaskRow';
import { useProjects, useTasks } from '../../app/workspace';

export function TasksTab({ project }: { project: Project }) {
  const tasks = useTasks();
  const projects = useProjects();
  const [scope, setScope] = useState<'open' | 'any'>('open');
  const [adding, setAdding] = useState(false);
  const today = todayKey();
  const archived = project.status === 'archived';

  const projectTasks = (tasks.data ?? []).filter((t) => t.project_id === project.id);
  const shown = sortTasks(filterTasks(projectTasks, { status: scope, assignee: null, projectId: project.id, priority: null, search: '' }));
  const progress = taskProgress(projectTasks);

  return (
    <div className="web-stack">
      {tasks.problem ? <ProblemBanner problem={tasks.problem} onRetry={() => void tasks.reload()} title="Couldn’t load the tasks" /> : null}
      <Card
        title="Tasks"
        description={progress.total > 0 ? `${progress.done} of ${progress.total} done` : undefined}
        actions={
          <>
            <SegmentedControl
              aria-label="Which tasks"
              value={scope}
              onChange={setScope}
              options={[
                { value: 'open', label: 'Open' },
                { value: 'any', label: 'All' },
              ]}
            />
            {!archived ? (
              <Button size="sm" icon={<IconPlus size={14} />} onClick={() => setAdding(true)}>
                Add
              </Button>
            ) : null}
          </>
        }
      >
        {progress.total > 0 ? (
          <div className="web-progress web-progress--wide" role="progressbar" aria-label="Tasks done" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
            <span className="web-progress__bar" style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} />
          </div>
        ) : null}
        {tasks.data === undefined ? (
          tasks.problem ? null : <LoadingRows rows={3} />
        ) : shown.length === 0 ? (
          <EmptyState compact icon={<IconTasks size={18} />} title={projectTasks.length === 0 ? 'No tasks in this project yet' : 'No open tasks'} />
        ) : (
          <ul className="web-task-list">
            {shown.map((task) => (
              <TaskRow key={task.id} task={task} today={today} showProject={false} />
            ))}
          </ul>
        )}
      </Card>
      {adding ? <NewTaskDialog open onClose={() => setAdding(false)} projects={projects.data ?? []} defaults={{ projectId: project.id }} /> : null}
    </div>
  );
}
