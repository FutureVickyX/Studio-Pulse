/**
 * A project's milestones: the planned order, status, target date, responsible member, internal
 * notes and linked tasks. Progress is counted from linked tasks done and deliverables delivered;
 * nothing completes on its own when a date passes. Milestones are archived, never deleted.
 */

import { useState } from 'react';
import type { FormEvent } from 'react';
import {
  Banner,
  Button,
  Card,
  Dialog,
  EmptyState,
  Field,
  IconButton,
  IconChevronDown,
  IconChevronUp,
  IconMore,
  IconPencil,
  IconPlus,
  Menu,
  Select,
  Switch,
  TextInput,
} from '@studio-pulse/ui';

import { validateName } from '../../lib/model';
import type { Project, Task } from '../../lib/model';
import * as ops from '../../lib/projectOps';
import { MILESTONE_STATUSES, MILESTONE_STATUS_LABEL, compareMilestones, milestoneProgress, moveMilestone } from '../../lib/projectModel';
import type { Milestone, MilestoneStatus } from '../../lib/projectModel';
import { formatWhen, todayKey } from '../../lib/format';
import { ConfirmDialog, DateInput, DueTag, LoadingRows, MemberSelect, ProblemBanner, useAction, useDraftId } from '../../components/common';
import { notifyProblem, notifySuccess } from '../../components/notices';
import { useRefresh, useTasks, useWorkspace } from '../../app/workspace';
import { useDeliverablePlan, useMilestonePlan } from '../../app/projectData';
import type { MilestonePlan } from '../../app/projectData';
import { ARCHIVED_HINT, MilestoneStatusBadge, ProgressBar, TaskPicker, useProjectAccess } from './common';

const TEXT_MAX = 4000;

export function MilestonesTab({ project }: { project: Project }) {
  const { client, memberName } = useWorkspace();
  const refresh = useRefresh();
  const plan = useMilestonePlan(project.id);
  const deliverables = useDeliverablePlan(project.id);
  const tasks = useTasks();
  const access = useProjectAccess(project);
  const action = useAction();
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<Milestone | 'new' | null>(null);
  const [archiving, setArchiving] = useState<Milestone | null>(null);
  const today = todayKey();

  const all = plan.data?.milestones ?? [];
  const active = all.filter((m) => m.archived_at === null).sort(compareMilestones);
  const archived = all.filter((m) => m.archived_at !== null).sort(compareMilestones);
  const links = plan.data?.taskLinks ?? [];
  const taskRows = tasks.data ?? [];
  const deliverableRows = deliverables.data?.deliverables ?? [];

  async function save(milestone: Milestone, patch: ops.MilestonePatch, success?: string): Promise<boolean> {
    const result = await action.run(() => ops.updateMilestone(client, milestone.id, milestone.version, patch), undefined, 'Couldn’t save the milestone:');
    refresh('project_milestones');
    if (!result) return false;
    if (result.status === 'conflict') {
      notifyProblem({ kind: 'conflict', message: 'Someone changed this milestone meanwhile. The list now shows their version; try again.' });
      return false;
    }
    if (success) notifySuccess(success);
    return true;
  }

  async function move(milestone: Milestone, direction: -1 | 1) {
    const ids = moveMilestone(active, milestone.id, direction);
    if (!ids) return;
    await action.run(() => ops.reorderMilestones(client, project.id, ids), undefined, 'Couldn’t reorder:');
    refresh('project_milestones');
  }

  return (
    <div className="web-stack">
      {plan.problem ? <ProblemBanner problem={plan.problem} onRetry={() => void plan.reload()} title="Couldn’t load the milestones" /> : null}
      <Card
        title="Milestones"
        description={active.length > 0 ? `${active.filter((m) => m.status === 'completed').length} of ${active.length} completed` : undefined}
        actions={
          <>
            {archived.length > 0 ? (
              <label className="web-switch">
                <Switch checked={showArchived} onChange={setShowArchived} aria-label="Show archived milestones" />
                <span>{`Archived (${archived.length})`}</span>
              </label>
            ) : null}
            {access.canPlan ? (
              <Button size="sm" icon={<IconPlus size={14} />} onClick={() => setEditing('new')}>
                Add milestone
              </Button>
            ) : null}
          </>
        }
      >
        {plan.data === undefined && !plan.problem ? (
          <LoadingRows rows={3} label="Loading milestones" />
        ) : active.length === 0 ? (
          <EmptyState compact title="No milestones yet">
            {access.canPlan
              ? 'Break the project into stages with a target date and a responsible member. Progress comes from the tasks and deliverables you link.'
              : access.archived
                ? ARCHIVED_HINT
                : 'The project lead or an owner or admin plans milestones.'}
          </EmptyState>
        ) : (
          <ol className="web-plan">
            {active.map((milestone, index) => {
              const progress = milestoneProgress(milestone.id, links, taskRows, deliverableRows);
              const finished = milestone.status === 'completed';
              return (
                <li key={milestone.id} className="web-plan__item">
                  <div className="web-plan__main">
                    <span className="web-plan__title">
                      <span className="web-plan__index" aria-hidden="true">
                        {index + 1}
                      </span>
                      <button type="button" className="web-plan__name" onClick={() => setEditing(milestone)}>
                        {milestone.title}
                      </button>
                      <MilestoneStatusBadge status={milestone.status} />
                    </span>
                    <span className="web-plan__meta">
                      {milestone.target_date ? <DueTag due={milestone.target_date} today={today} finished={finished} /> : <span>No target date</span>}
                      <span>{milestone.owner_id ? memberName(milestone.owner_id) : 'No one responsible'}</span>
                      {progress.total > 0 ? <span>{`${progress.done}/${progress.total} done`}</span> : <span>Nothing linked</span>}
                      {finished && milestone.completed_at ? <span>{`Completed ${formatWhen(milestone.completed_at)}`}</span> : null}
                    </span>
                    <ProgressBar progress={progress} label={`Progress of ${milestone.title}`} />
                    {milestone.description ? <p className="web-plan__text">{milestone.description}</p> : null}
                  </div>
                  {access.canPlan ? (
                    <div className="web-plan__actions">
                      <IconButton
                        label={`Move “${milestone.title}” up`}
                        icon={<IconChevronUp size={14} />}
                        disabled={index === 0 || action.pending}
                        onClick={() => void move(milestone, -1)}
                      />
                      <IconButton
                        label={`Move “${milestone.title}” down`}
                        icon={<IconChevronDown size={14} />}
                        disabled={index === active.length - 1 || action.pending}
                        onClick={() => void move(milestone, 1)}
                      />
                      <IconButton label={`Edit “${milestone.title}”`} icon={<IconPencil size={14} />} onClick={() => setEditing(milestone)} />
                      <Menu
                        aria-label={`More for “${milestone.title}”`}
                        placement="bottom-end"
                        items={[
                          ...MILESTONE_STATUSES.filter((s) => s !== milestone.status).map((status) => ({
                            id: status,
                            label: `Mark ${MILESTONE_STATUS_LABEL[status].toLowerCase()}`,
                            onSelect: () => void save(milestone, { status }),
                          })),
                          { id: 'archive', label: 'Archive…', onSelect: () => setArchiving(milestone) },
                        ]}
                        trigger={(props) => (
                          <Button {...props} size="sm" variant="ghost" className="sp-btn--icon" aria-label={`More for “${milestone.title}”`} icon={<IconMore size={14} />}>
                            <span className="sp-visually-hidden">More</span>
                          </Button>
                        )}
                      />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
      </Card>

      {showArchived && archived.length > 0 ? (
        <Card title="Archived milestones" description="Kept with their links; left out of progress, deadlines and new client reports.">
          <ul className="web-rows">
            {archived.map((milestone) => (
              <li key={milestone.id} className="web-row web-row--static">
                <span className="web-row__main">
                  <span className="web-row__title">{milestone.title}</span>
                  <span className="web-row__sub">{MILESTONE_STATUS_LABEL[milestone.status]}</span>
                </span>
                {access.canPlan ? (
                  <Button size="sm" onClick={() => void save(milestone, { archived_at: null }, 'Milestone restored.')} disabled={action.pending}>
                    Restore
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {editing ? (
        <MilestoneDialog
          project={project}
          milestone={editing === 'new' ? undefined : editing}
          plan={plan.data}
          tasks={taskRows}
          readOnly={!access.canPlan}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <ConfirmDialog
        open={archiving !== null}
        title={archiving ? `Archive “${archiving.title}”?` : 'Archive milestone?'}
        confirmLabel="Archive"
        onClose={() => setArchiving(null)}
        onConfirm={() => (archiving ? save(archiving, { archived_at: new Date().toISOString() }, 'Milestone archived.') : Promise.resolve(false))}
      >
        <p className="web-dialog-text">
          It leaves the plan, progress and deadlines, and can’t be added to new client reports. Its task links and deliverables are kept, and you can restore it at
          any time.
        </p>
      </ConfirmDialog>
    </div>
  );
}

function MilestoneDialog({
  project,
  milestone,
  plan,
  tasks,
  readOnly,
  onClose,
}: {
  project: Project;
  milestone?: Milestone;
  plan: MilestonePlan | undefined;
  tasks: readonly Task[];
  readOnly: boolean;
  onClose: () => void;
}) {
  const { client, workspace, user, members } = useWorkspace();
  const refresh = useRefresh();
  const action = useAction();
  const draftId = useDraftId();
  const linked = (plan?.taskLinks ?? []).filter((l) => milestone && l.milestone_id === milestone.id).map((l) => l.task_id);
  const [title, setTitle] = useState(milestone?.title ?? '');
  const [description, setDescription] = useState(milestone?.description ?? '');
  const [internalNotes, setInternalNotes] = useState(milestone?.internal_notes ?? '');
  const [status, setStatus] = useState<MilestoneStatus>(milestone?.status ?? 'planned');
  const [targetDate, setTargetDate] = useState<string | null>(milestone?.target_date ?? null);
  const [ownerId, setOwnerId] = useState<string | null>(milestone ? milestone.owner_id : null);
  const [taskIds, setTaskIds] = useState<string[]>(linked);
  const [touched, setTouched] = useState(false);
  // The version the fields were filled from: a teammate's save meanwhile is reported, not overwritten.
  const [base, setBase] = useState<Milestone | undefined>(milestone);
  const [conflict, setConflict] = useState<Milestone | null>(null);

  const titleError = touched ? validateName(title, 'The title', 200) : null;
  const descriptionError = description.length > TEXT_MAX ? 'The description can be at most 4,000 characters.' : null;
  const notesError = internalNotes.length > TEXT_MAX ? 'Internal notes can be at most 4,000 characters.' : null;

  function adopt(current: Milestone) {
    setTitle(current.title);
    setDescription(current.description);
    setInternalNotes(current.internal_notes);
    setStatus(current.status);
    setTargetDate(current.target_date);
    setOwnerId(current.owner_id);
    setBase(current);
    setConflict(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (readOnly) return;
    setTouched(true);
    if (validateName(title, 'The title', 200) || descriptionError || notesError) return;
    const fields = { title: title.trim(), description, internal_notes: internalNotes, status, target_date: targetDate, owner_id: ownerId };
    if (!milestone) {
      const position = (plan?.milestones ?? []).reduce((max, m) => Math.max(max, m.position), -1) + 1;
      const created = await action.run(
        async () => {
          const row = await ops.createMilestone(client, { workspace_id: workspace.id, project_id: project.id, position, ...fields }, user.id, draftId.id());
          await ops.setLinkedTasks(client, workspace.id, { kind: 'milestone', id: row.id }, [], taskIds);
          return row;
        },
        'Milestone added.',
        'Couldn’t add the milestone:',
      );
      refresh('project_milestones');
      if (!created) return;
      draftId.done();
      onClose();
      return;
    }
    const against = conflict ?? base ?? milestone;
    const patch = Object.fromEntries(Object.entries(fields).filter(([key, value]) => against[key as keyof typeof fields] !== value)) as ops.MilestonePatch;
    const result = await action.run(
      async () => {
        const saved = Object.keys(patch).length > 0 ? await ops.updateMilestone(client, milestone.id, against.version, patch) : null;
        if (saved?.status === 'conflict') return saved;
        await ops.setLinkedTasks(client, workspace.id, { kind: 'milestone', id: milestone.id }, linked, taskIds);
        return saved ?? { status: 'saved' as const, row: against };
      },
      undefined,
      'Couldn’t save the milestone:',
    );
    refresh('project_milestones');
    if (!result) return;
    if (result.status === 'conflict') {
      setConflict(result.current);
      notifyProblem({ kind: 'conflict', message: 'Someone else saved this milestone meanwhile. Review their version below.' });
      return;
    }
    onClose();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={readOnly ? (milestone?.title ?? 'Milestone') : milestone ? 'Edit milestone' : 'New milestone'}
      size="md"
      dismissible={!action.pending}
      footer={
        readOnly ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <>
            <Button onClick={onClose} disabled={action.pending}>
              Cancel
            </Button>
            <Button variant="primary" pending={action.pending} onClick={(e) => void submit(e)}>
              {milestone ? (conflict ? 'Save over their changes' : 'Save') : 'Add milestone'}
            </Button>
          </>
        )
      }
    >
      <form className="web-form" onSubmit={(e) => void submit(e)} noValidate>
        {conflict ? (
          <Banner
            tone="warning"
            title="Changed by someone else"
            action={
              <Button size="sm" onClick={() => adopt(conflict)}>
                Use their version
              </Button>
            }
          >
            {`Current values: “${conflict.title}”, ${MILESTONE_STATUS_LABEL[conflict.status]}. Saving now keeps your values instead.`}
          </Banner>
        ) : null}
        <Field label="Title" htmlFor="milestone-title" error={titleError}>
          <TextInput id="milestone-title" value={title} autoFocus={!readOnly} readOnly={readOnly} invalid={Boolean(titleError)} onChange={(e) => setTitle(e.currentTarget.value)} />
        </Field>
        <div className="web-form__grid">
          <Field label="Status" htmlFor="milestone-status" hint="Nothing completes on its own when the date passes.">
            <Select
              id="milestone-status"
              value={status}
              disabled={readOnly}
              options={MILESTONE_STATUSES.map((s) => ({ value: s, label: MILESTONE_STATUS_LABEL[s] }))}
              onChange={setStatus}
            />
          </Field>
          <Field label="Target date" htmlFor="milestone-target">
            <DateInput id="milestone-target" value={targetDate} onChange={setTargetDate} disabled={readOnly} />
          </Field>
          <Field label="Responsible" htmlFor="milestone-owner">
            <MemberSelect id="milestone-owner" members={members} value={ownerId} onChange={setOwnerId} noneLabel="No one" disabled={readOnly} />
          </Field>
        </div>
        <Field label="Description" htmlFor="milestone-description" error={descriptionError} hint="Can be shown in a client report when you include descriptions.">
          <textarea
            id="milestone-description"
            className="sp-input web-textarea"
            rows={3}
            readOnly={readOnly}
            value={description}
            onChange={(e) => setDescription(e.currentTarget.value)}
          />
        </Field>
        <Field label="Internal notes" htmlFor="milestone-notes" error={notesError} hint="Only for the team: never included in a client report.">
          <textarea
            id="milestone-notes"
            className="sp-input web-textarea"
            rows={3}
            readOnly={readOnly}
            value={internalNotes}
            onChange={(e) => setInternalNotes(e.currentTarget.value)}
          />
        </Field>
        <fieldset className="web-fieldset">
          <legend className="web-section__title">Linked tasks</legend>
          <TaskPicker tasks={tasks} projectId={project.id} value={taskIds} onChange={setTaskIds} disabled={readOnly} />
        </fieldset>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
