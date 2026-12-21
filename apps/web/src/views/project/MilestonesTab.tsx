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
import { setQueryData } from '../../lib/store';
import type { QueryResult } from '../../lib/store';
import { ConfirmDialog, DateInput, DueTag, LoadingRows, MemberSelect, ProblemBanner, useAction, useDraftId } from '../../components/common';
import { notifyProblem, notifySuccess } from '../../components/notices';
import { keys, useRefresh, useTasks, useWorkspace } from '../../app/workspace';
import { useDeliverablePlan, useMilestonePlan } from '../../app/projectData';
import type { MilestonePlan } from '../../app/projectData';
import { ARCHIVED_HINT, MilestoneStatusBadge, ProgressBar, TaskPicker, useProjectAccess } from './common';
import { afterLinkStep, latestRow, linkChanges, milestonePatch, tasksOfProject, withPlanRow } from './planEdit';
import type { LinkState, MilestoneFields } from './planEdit';

const TEXT_MAX = 4000;

/**
 * A milestone the server just returned (saved, added, or the newer copy behind a conflict) goes
 * into the cached plan at once (`withPlanRow`): reopened before the refetch lands, its dialog
 * starts from this version. Not loaded: its first load brings the row.
 */
function cacheMilestone(workspaceId: string, row: Milestone): void {
  setQueryData<MilestonePlan>(keys.milestonePlan(workspaceId, row.project_id), (plan) => withPlanRow(plan, 'milestones', row));
}

export function MilestonesTab({ project }: { project: Project }) {
  const { client, workspace, memberName } = useWorkspace();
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
    if (result) cacheMilestone(workspace.id, result.status === 'saved' ? result.row : result.current);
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
          key={editing === 'new' ? 'new' : editing.id}
          project={project}
          milestone={editing === 'new' ? undefined : editing}
          plan={plan.data}
          tasks={tasks}
          canPlan={access.canPlan}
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

/** Exported for the server-render tests; opened only from the tab. */
export function MilestoneDialog({
  project,
  milestone,
  plan,
  tasks,
  canPlan,
  onClose,
}: {
  project: Project;
  /** Absent: a new milestone. */
  milestone?: Milestone;
  plan: MilestonePlan | undefined;
  tasks: QueryResult<Task[]>;
  /** A project editor on an active project. */
  canPlan: boolean;
  onClose: () => void;
}) {
  const { client, workspace, user, members } = useWorkspace();
  const refresh = useRefresh();
  const action = useAction();
  const draftId = useDraftId();
  // The row the fields were filled from or last saved: a teammate's save meanwhile is reported,
  // not overwritten. Once a new milestone is added the dialog edits that row, so a retry after a
  // failed task link updates it instead of adding it again.
  const [base, setBase] = useState<Milestone | undefined>(milestone);
  const [conflict, setConflict] = useState<Milestone | null>(null);
  // The row as it is now (in the plan, or with a conflict): archived meanwhile, it turns read-only.
  const live = latestRow(base ? plan?.milestones.find((m) => m.id === base.id) : undefined, conflict, base);
  const archivedRow = live?.archived_at != null;
  // An archived milestone is read-only until restored (the database refuses any other change, 22023).
  const readOnly = !canPlan || archivedRow;
  const [title, setTitle] = useState(milestone?.title ?? '');
  const [description, setDescription] = useState(milestone?.description ?? '');
  const [internalNotes, setInternalNotes] = useState(milestone?.internal_notes ?? '');
  const [status, setStatus] = useState<MilestoneStatus>(milestone?.status ?? 'planned');
  const [targetDate, setTargetDate] = useState<string | null>(milestone?.target_date ?? null);
  const [ownerId, setOwnerId] = useState<string | null>(milestone ? milestone.owner_id : null);
  const linkedIn = (id: string) => (plan?.taskLinks ?? []).filter((l) => l.milestone_id === id).map((l) => l.task_id);
  // What was linked when the dialog opened (or last saved), and what a failed save may have
  // changed: a save applies only the user's ticks.
  const [linkState, setLinkState] = useState<LinkState>(() => ({ initial: milestone ? linkedIn(milestone.id) : [], uncertain: [] }));
  const [taskIds, setTaskIds] = useState<readonly string[]>(linkState.initial);
  const [touched, setTouched] = useState(false);
  // Read-only: the stored values (the list's, or a conflict's), not edits that can no longer be saved.
  const stored = readOnly ? live : undefined;
  const shown = stored
    ? { ...stored, taskIds: plan ? linkedIn(stored.id) : taskIds }
    : { title, description, internal_notes: internalNotes, status, target_date: targetDate, owner_id: ownerId, taskIds };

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

  /** Add the milestone, or send the fields changed since `base`: the saved row, or null when it stopped there. */
  async function saveFields(fields: MilestoneFields): Promise<{ row: Milestone; wrote: 'added' | 'saved' | null } | null> {
    let from = base;
    let wrote: 'added' | 'saved' | null = null;
    if (!from) {
      const position = (plan?.milestones ?? []).reduce((max, m) => Math.max(max, m.position), -1) + 1;
      const created = await action.run(
        () => ops.createMilestone(client, { workspace_id: workspace.id, project_id: project.id, position, ...fields }, user.id, draftId.id()),
        undefined,
        'Couldn’t add the milestone:',
      );
      if (!created) return null;
      draftId.done();
      cacheMilestone(workspace.id, created);
      // From here on the dialog edits this row (a retry updates it instead of adding it again);
      // the form keeps the user's values for the update below.
      setBase(created);
      from = created;
      wrote = 'added';
    }
    // After an add: a retry whose first attempt was stored gets that row back (insertOnce), so
    // edits made since go in as an update instead of being dropped.
    const patch = milestonePatch(from, fields);
    if (Object.keys(patch).length === 0) {
      if (wrote) adopt(from);
      return { row: from, wrote };
    }
    const row = from;
    // Over a conflict: their version, with only the fields this user changed.
    const result = await action.run(
      () => ops.updateMilestone(client, row.id, (conflict ?? row).version, patch),
      undefined,
      wrote === 'added' ? 'The milestone was added, but your latest changes couldn’t be saved:' : 'Couldn’t save the milestone:',
    );
    if (!result) return null;
    cacheMilestone(workspace.id, result.status === 'saved' ? result.row : result.current);
    if (result.status === 'conflict') {
      setConflict(result.current);
      notifyProblem({ kind: 'conflict', message: 'Someone else saved this milestone meanwhile. Review their version below.' });
      return null;
    }
    // Moved forward before linking, so a retry after a failed link is not a conflict with this save.
    adopt(result.row);
    return { row: result.row, wrote: wrote ?? 'saved' };
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (readOnly) return;
    setTouched(true);
    if (validateName(title, 'The title', 200) || descriptionError || notesError) return;
    const saved = await saveFields({ title: title.trim(), description, internal_notes: internalNotes, status, target_date: targetDate, owner_id: ownerId });
    if (!saved) {
      refresh('project_milestones');
      return;
    }
    const links = linkChanges(linkState.initial, taskIds, tasksOfProject(tasks.data, project.id), linkState.uncertain);
    const linked = await action.run(
      () => ops.setLinkedTasks(client, workspace.id, { kind: 'milestone', id: saved.row.id }, links.current, links.wanted).then(() => true),
      undefined,
      saved.wrote === 'added'
        ? 'The milestone was added, but its tasks couldn’t be linked:'
        : saved.wrote === 'saved'
          ? 'Saved, but the linked tasks couldn’t be updated:'
          : 'Couldn’t update the linked tasks:',
    );
    // A failed step may have applied part of it: the next save sends those tasks again.
    setLinkState((state) => afterLinkStep(state, links, Boolean(linked)));
    refresh('project_milestones');
    if (!linked) return;
    setTaskIds(links.wanted);
    // A new milestone, also when a retry finished linking its tasks.
    if (milestone === undefined) notifySuccess('Milestone added.');
    onClose();
  }

  async function restore() {
    if (!live) return;
    const result = await action.run(() => ops.updateMilestone(client, live.id, live.version, { archived_at: null }), undefined, 'Couldn’t restore:');
    if (result) cacheMilestone(workspace.id, result.status === 'saved' ? result.row : result.current);
    refresh('project_milestones');
    if (!result) return;
    if (result.status === 'conflict') {
      notifyProblem({ kind: 'conflict', message: 'Someone changed this milestone meanwhile. Try again.' });
      return;
    }
    notifySuccess('Milestone restored.');
    onClose();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={readOnly ? (live?.title ?? 'Milestone') : live ? 'Edit milestone' : 'New milestone'}
      size="md"
      dismissible={!action.pending}
      footerStart={
        archivedRow && canPlan ? (
          <Button onClick={() => void restore()} disabled={action.pending}>
            Restore
          </Button>
        ) : undefined
      }
      footer={
        readOnly ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <>
            <Button onClick={onClose} disabled={action.pending}>
              Cancel
            </Button>
            <Button variant="primary" pending={action.pending} onClick={(e) => void submit(e)}>
              {live ? (conflict ? 'Save over their changes' : 'Save') : 'Add milestone'}
            </Button>
          </>
        )
      }
    >
      <form className="web-form" onSubmit={(e) => void submit(e)} noValidate>
        {archivedRow ? (
          <Banner tone="neutral" title="Archived">
            {canPlan ? 'Read-only while archived. Restore it to make changes.' : 'Archived milestones are read-only.'}
          </Banner>
        ) : null}
        {conflict && !readOnly ? (
          <Banner
            tone="warning"
            title="Changed by someone else"
            action={
              <Button size="sm" onClick={() => adopt(conflict)}>
                Use their version
              </Button>
            }
          >
            {`Current values: “${conflict.title}”, ${MILESTONE_STATUS_LABEL[conflict.status]}. Saving now keeps their version, with the fields you changed.`}
          </Banner>
        ) : null}
        <Field label="Title" htmlFor="milestone-title" error={titleError}>
          <TextInput id="milestone-title" value={shown.title} autoFocus={!readOnly} readOnly={readOnly} invalid={Boolean(titleError)} onChange={(e) => setTitle(e.currentTarget.value)} />
        </Field>
        <div className="web-form__grid">
          <Field label="Status" htmlFor="milestone-status" hint="Nothing completes on its own when the date passes.">
            <Select
              id="milestone-status"
              value={shown.status}
              disabled={readOnly}
              options={MILESTONE_STATUSES.map((s) => ({ value: s, label: MILESTONE_STATUS_LABEL[s] }))}
              onChange={setStatus}
            />
          </Field>
          <Field label="Target date" htmlFor="milestone-target">
            <DateInput id="milestone-target" value={shown.target_date} onChange={setTargetDate} disabled={readOnly} />
          </Field>
          <Field label="Responsible" htmlFor="milestone-owner">
            <MemberSelect id="milestone-owner" members={members} value={shown.owner_id} onChange={setOwnerId} noneLabel="No one" disabled={readOnly} />
          </Field>
        </div>
        <Field label="Description" htmlFor="milestone-description" error={descriptionError} hint="Can be shown in a client report when you include descriptions.">
          <textarea
            id="milestone-description"
            className="sp-input web-textarea"
            rows={3}
            readOnly={readOnly}
            value={shown.description}
            onChange={(e) => setDescription(e.currentTarget.value)}
          />
        </Field>
        <Field label="Internal notes" htmlFor="milestone-notes" error={notesError} hint="Only for the team: never included in a client report.">
          <textarea
            id="milestone-notes"
            className="sp-input web-textarea"
            rows={3}
            readOnly={readOnly}
            value={shown.internal_notes}
            onChange={(e) => setInternalNotes(e.currentTarget.value)}
          />
        </Field>
        <fieldset className="web-fieldset">
          <legend className="web-section__title">Linked tasks</legend>
          <TaskPicker
            tasks={tasks.data}
            problem={tasks.problem}
            onRetry={() => void tasks.reload()}
            projectId={project.id}
            value={shown.taskIds}
            onChange={setTaskIds}
            disabled={readOnly}
          />
        </fieldset>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
