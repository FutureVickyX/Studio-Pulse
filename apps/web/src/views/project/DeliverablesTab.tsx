/**
 * A project's deliverables: five statuses from planned to delivered, an optional milestone,
 * responsible member, due date and delivery link, linked tasks, an internal checklist and the
 * completion history. The responsible member works on their deliverable (status, dates, link,
 * checklist, tasks) but only the project's editors reassign, move or archive it. No payments,
 * invoices or contracts.
 */

import { useState } from 'react';
import type { FormEvent } from 'react';
import {
  Banner,
  Button,
  Card,
  Checkbox,
  Dialog,
  EmptyState,
  Field,
  IconPlus,
  IconTrash,
  Select,
  Switch,
  TextInput,
} from '@studio-pulse/ui';

import { validateName } from '../../lib/model';
import type { Project, Task } from '../../lib/model';
import * as ops from '../../lib/projectOps';
import {
  DELIVERABLE_STATUSES,
  DELIVERABLE_STATUS_LABEL,
  canWorkOnDeliverable,
  checklistProgress,
  compareDeliverables,
  compareMilestones,
  deliverableHistory,
  describeActivity,
  normalizeUrl,
} from '../../lib/projectModel';
import type { Deliverable, DeliverableItem, DeliverableStatus, Milestone } from '../../lib/projectModel';
import { formatDay, formatWhen, todayKey } from '../../lib/format';
import { ConfirmDialog, DateInput, DueTag, LoadingRows, MemberSelect, ProblemBanner, useAction, useDraftId } from '../../components/common';
import { notifyProblem, notifySuccess } from '../../components/notices';
import { setQueryData } from '../../lib/store';
import type { QueryResult } from '../../lib/store';
import { keys, useRefresh, useTasks, useWorkspace } from '../../app/workspace';
import { useDeliverablePlan, useMilestonePlan, useSubjectActivity } from '../../app/projectData';
import type { DeliverablePlan } from '../../app/projectData';
import { ARCHIVED_HINT, DeliverableStatusBadge, ExternalLink, ProgressBar, TaskPicker, useProjectAccess } from './common';
import { afterLinkStep, deliverablePatch, latestRow, linkChanges, reassignsWithoutRight, tasksOfProject, withPlanRow } from './planEdit';
import type { DeliverableFields, LinkState } from './planEdit';

type StatusFilter = DeliverableStatus | 'all' | 'open';
const NO_MILESTONE = '';

/**
 * A deliverable the server just returned (saved, added, or the newer copy behind a conflict) goes
 * into the cached plan at once (`withPlanRow`): reopened before the refetch lands, its dialog
 * starts from this version. Not loaded: its first load brings the row.
 */
function cacheDeliverable(workspaceId: string, row: Deliverable): void {
  setQueryData<DeliverablePlan>(keys.deliverablePlan(workspaceId, row.project_id), (plan) => withPlanRow(plan, 'deliverables', row));
}

export function DeliverablesTab({ project }: { project: Project }) {
  const { memberName, user } = useWorkspace();
  const plan = useDeliverablePlan(project.id);
  const milestones = useMilestonePlan(project.id);
  const tasks = useTasks();
  const access = useProjectAccess(project);
  const [filter, setFilter] = useState<StatusFilter>('open');
  const [showArchived, setShowArchived] = useState(false);
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const today = todayKey();

  const all = plan.data?.deliverables ?? [];
  const active = all.filter((d) => d.archived_at === null).sort(compareDeliverables);
  const archived = all.filter((d) => d.archived_at !== null).sort(compareDeliverables);
  const shown = active.filter((d) => (filter === 'all' ? true : filter === 'open' ? d.status !== 'delivered' : d.status === filter));
  const milestoneTitle = new Map((milestones.data?.milestones ?? []).map((m) => [m.id, m.title]));
  const items = plan.data?.items ?? [];
  const taskLinks = plan.data?.taskLinks ?? [];
  const selected = open && open !== 'new' ? all.find((d) => d.id === open) : undefined;

  return (
    <div className="web-stack">
      {plan.problem ? <ProblemBanner problem={plan.problem} onRetry={() => void plan.reload()} title="Couldn’t load the deliverables" /> : null}
      <Card
        title="Deliverables"
        description={active.length > 0 ? `${active.filter((d) => d.status === 'delivered').length} of ${active.length} delivered` : undefined}
        actions={
          <>
            <Select
              aria-label="Which deliverables"
              selectSize="sm"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'open', label: 'Not delivered' },
                { value: 'all', label: 'All' },
                ...DELIVERABLE_STATUSES.map((s) => ({ value: s, label: DELIVERABLE_STATUS_LABEL[s] })),
              ]}
            />
            {archived.length > 0 ? (
              <label className="web-switch">
                <Switch checked={showArchived} onChange={setShowArchived} aria-label="Show archived deliverables" />
                <span>{`Archived (${archived.length})`}</span>
              </label>
            ) : null}
            {access.canPlan ? (
              <Button size="sm" icon={<IconPlus size={14} />} onClick={() => setOpen('new')}>
                Add deliverable
              </Button>
            ) : null}
          </>
        }
      >
        {plan.data === undefined && !plan.problem ? (
          <LoadingRows rows={3} label="Loading deliverables" />
        ) : active.length === 0 ? (
          <EmptyState compact title="No deliverables yet">
            {access.canPlan
              ? 'List what the client receives, who is responsible and when it is due. Mark each one delivered when it is handed over.'
              : access.archived
                ? ARCHIVED_HINT
                : 'The project lead or an owner or admin adds deliverables.'}
          </EmptyState>
        ) : shown.length === 0 ? (
          <EmptyState compact title="Nothing matches this filter" />
        ) : (
          <ul className="web-rows">
            {shown.map((deliverable) => {
              const checklist = checklistProgress(items.filter((i) => i.deliverable_id === deliverable.id));
              const linkedTasks = taskLinks.filter((l) => l.deliverable_id === deliverable.id).length;
              const delivered = deliverable.status === 'delivered';
              const mine = deliverable.owner_id === user.id;
              return (
                <li key={deliverable.id}>
                  <button type="button" className="web-row" onClick={() => setOpen(deliverable.id)}>
                    <span className="web-row__main">
                      <span className="web-row__title">{deliverable.title}</span>
                      <span className="web-row__sub">
                        {[
                          deliverable.milestone_id ? (milestoneTitle.get(deliverable.milestone_id) ?? 'A milestone') : null,
                          deliverable.owner_id ? (mine ? 'You' : memberName(deliverable.owner_id)) : 'No one responsible',
                          checklist.total > 0 ? `Checklist ${checklist.done}/${checklist.total}` : null,
                          linkedTasks > 0 ? `${linkedTasks} ${linkedTasks === 1 ? 'task' : 'tasks'}` : null,
                          delivered && deliverable.delivered_at ? `Delivered ${formatWhen(deliverable.delivered_at)}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                    <span className="web-row__aside web-row__aside--stack">
                      {deliverable.due_date && !delivered ? <DueTag due={deliverable.due_date} today={today} /> : null}
                      <DeliverableStatusBadge status={deliverable.status} />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {showArchived && archived.length > 0 ? (
        <Card title="Archived deliverables" description="Kept with their checklist and history; left out of progress, deadlines and new client reports.">
          <ul className="web-rows">
            {archived.map((deliverable) => (
              <li key={deliverable.id}>
                <button type="button" className="web-row" onClick={() => setOpen(deliverable.id)}>
                  <span className="web-row__main">
                    <span className="web-row__title">{deliverable.title}</span>
                  </span>
                  <span className="web-row__aside">
                    <DeliverableStatusBadge status={deliverable.status} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {open === 'new' ? (
        <DeliverableDialog
          project={project}
          plan={plan.data}
          milestones={milestones.data?.milestones ?? []}
          tasks={tasks}
          editor={access.canPlan}
          archivedProject={access.archived}
          onClose={() => setOpen(null)}
        />
      ) : selected ? (
        <DeliverableDialog
          key={selected.id}
          project={project}
          deliverable={selected}
          plan={plan.data}
          milestones={milestones.data?.milestones ?? []}
          tasks={tasks}
          editor={access.editor}
          archivedProject={access.archived}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </div>
  );
}

/** Exported for the server-render tests; opened only from the tab. */
export function DeliverableDialog({
  project,
  deliverable,
  plan,
  milestones,
  tasks,
  editor,
  archivedProject,
  onClose,
}: {
  project: Project;
  /** Absent: a new deliverable. */
  deliverable?: Deliverable;
  plan: DeliverablePlan | undefined;
  milestones: readonly Milestone[];
  tasks: QueryResult<Task[]>;
  /** A project editor (owner, admin or the lead). */
  editor: boolean;
  archivedProject: boolean;
  onClose: () => void;
}) {
  const { client, workspace, user, members } = useWorkspace();
  const refresh = useRefresh();
  const action = useAction();
  const draftId = useDraftId();
  const [archiving, setArchiving] = useState(false);

  // The row the fields were filled from or last saved: a teammate's save meanwhile is reported,
  // not overwritten. Once a new deliverable is added the dialog edits that row, so a retry after a
  // failed task link updates it instead of adding it again.
  const [base, setBase] = useState<Deliverable | undefined>(deliverable);
  const [conflict, setConflict] = useState<Deliverable | null>(null);
  // The row as it is now (teammates' changes arrive in the list, or with a conflict): it decides what may change.
  const live = latestRow(base ? plan?.deliverables.find((d) => d.id === base.id) : undefined, conflict, base);
  const archivedRow = live?.archived_at != null;
  // An archived deliverable is read-only until restored (the database refuses any other change, 22023).
  const canWork = !archivedProject && !archivedRow && (live ? canWorkOnDeliverable(live, editor, user.id) : editor);
  // Only the project's editors reassign, move or archive (project_deliverables_guard_fields).
  const canManage = editor && !archivedProject;
  const readOnly = !canWork;

  const [title, setTitle] = useState(deliverable?.title ?? '');
  const [description, setDescription] = useState(deliverable?.description ?? '');
  const [status, setStatus] = useState<DeliverableStatus>(deliverable?.status ?? 'planned');
  const [milestoneId, setMilestoneId] = useState<string | null>(deliverable?.milestone_id ?? null);
  const [ownerId, setOwnerId] = useState<string | null>(deliverable ? deliverable.owner_id : null);
  const [dueDate, setDueDate] = useState<string | null>(deliverable?.due_date ?? null);
  const [link, setLink] = useState(deliverable?.delivery_url ?? '');
  const linkedIn = (id: string) => (plan?.taskLinks ?? []).filter((l) => l.deliverable_id === id).map((l) => l.task_id);
  // What was linked when the dialog opened (or last saved), and what a failed save may have
  // changed: a save applies only the user's ticks.
  const [linkState, setLinkState] = useState<LinkState>(() => ({ initial: deliverable ? linkedIn(deliverable.id) : [], uncertain: [] }));
  const [taskIds, setTaskIds] = useState<readonly string[]>(linkState.initial);
  const [touched, setTouched] = useState(false);
  // Read-only: the stored values (the list's, or a conflict's), not edits that can no longer be saved.
  const stored = readOnly ? live : undefined;
  const shown = stored
    ? { ...stored, taskIds: plan ? linkedIn(stored.id) : taskIds }
    : { title, description, status, due_date: dueDate, milestone_id: milestoneId, owner_id: ownerId, taskIds };

  const titleError = touched ? validateName(title, 'The title', 200) : null;
  const descriptionError = description.length > 4000 ? 'The description can be at most 4,000 characters.' : null;
  const linkCheck = link.trim() === '' ? null : normalizeUrl(link);
  const linkError = touched && linkCheck && !linkCheck.ok ? linkCheck.message : null;
  // Active milestones, plus the current one if it was archived meanwhile.
  const milestoneOptions = [...milestones]
    .filter((m) => m.archived_at === null || m.id === shown.milestone_id)
    .sort(compareMilestones)
    .map((m) => ({ value: m.id, label: m.archived_at ? `${m.title} (archived)` : m.title }));

  function adopt(current: Deliverable) {
    setTitle(current.title);
    setDescription(current.description);
    setStatus(current.status);
    setMilestoneId(current.milestone_id);
    setOwnerId(current.owner_id);
    setDueDate(current.due_date);
    setLink(current.delivery_url ?? '');
    setBase(current);
    setConflict(null);
  }

  /** Add the deliverable, or send the fields changed since `base`: the saved row, or null when it stopped there. */
  async function saveFields(fields: DeliverableFields): Promise<{ row: Deliverable; wrote: 'added' | 'saved' | null } | null> {
    let from = base;
    let wrote: 'added' | 'saved' | null = null;
    if (!from) {
      const created = await action.run(
        () => ops.createDeliverable(client, { workspace_id: workspace.id, project_id: project.id, ...fields }, user.id, draftId.id()),
        undefined,
        'Couldn’t add the deliverable:',
      );
      if (!created) return null;
      draftId.done();
      cacheDeliverable(workspace.id, created);
      // From here on the dialog edits this row (a retry updates it instead of adding it again);
      // the form keeps the user's values for the update below.
      setBase(created);
      from = created;
      wrote = 'added';
    }
    // After an add: a retry whose first attempt was stored gets that row back (insertOnce), so
    // edits made since go in as an update instead of being dropped.
    const patch = deliverablePatch(from, fields, canManage);
    if (Object.keys(patch).length === 0) {
      if (wrote) adopt(from);
      return { row: from, wrote };
    }
    const row = from;
    // Over a conflict: their version, with only the fields this user changed.
    const result = await action.run(
      () => ops.updateDeliverable(client, row.id, (conflict ?? row).version, patch),
      undefined,
      wrote === 'added' ? 'The deliverable was added, but your latest changes couldn’t be saved:' : 'Couldn’t save the deliverable:',
    );
    if (!result) return null;
    cacheDeliverable(workspace.id, result.status === 'saved' ? result.row : result.current);
    if (result.status === 'conflict') {
      setConflict(result.current);
      notifyProblem({ kind: 'conflict', message: 'Someone else saved this deliverable meanwhile. Review their version below.' });
      return null;
    }
    // Moved forward before linking, so a retry after a failed link is not a conflict with this save.
    adopt(result.row);
    return { row: result.row, wrote: wrote ?? 'saved' };
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canWork) return;
    setTouched(true);
    if (validateName(title, 'The title', 200) || descriptionError || (linkCheck && !linkCheck.ok)) return;
    const fields: DeliverableFields = {
      title: title.trim(),
      description,
      status,
      due_date: dueDate,
      delivery_url: linkCheck?.ok ? linkCheck.url : null,
      milestone_id: milestoneId,
      owner_id: ownerId,
    };
    if (base && reassignsWithoutRight(base, fields, canManage)) {
      // Saved without them, the move would be dropped while the save reports success. Put back as
      // the dialog found them, a second Save keeps the user's other changes.
      setMilestoneId(base.milestone_id);
      setOwnerId(base.owner_id);
      notifyProblem({
        kind: 'permission',
        message: 'You can no longer reassign or move this deliverable, so its milestone and responsible member were put back. Save again to keep your other changes.',
      });
      return;
    }
    const saved = await saveFields(fields);
    if (!saved) {
      refresh('project_deliverables');
      return;
    }
    const links = linkChanges(linkState.initial, taskIds, tasksOfProject(tasks.data, project.id), linkState.uncertain);
    const linked = await action.run(
      () => ops.setLinkedTasks(client, workspace.id, { kind: 'deliverable', id: saved.row.id }, links.current, links.wanted).then(() => true),
      undefined,
      saved.wrote === 'added'
        ? 'The deliverable was added, but its tasks couldn’t be linked:'
        : saved.wrote === 'saved'
          ? 'Saved, but the linked tasks couldn’t be updated:'
          : 'Couldn’t update the linked tasks:',
    );
    // A failed step may have applied part of it: the next save sends those tasks again.
    setLinkState((state) => afterLinkStep(state, links, Boolean(linked)));
    refresh('project_deliverables');
    if (!linked) return;
    setTaskIds(links.wanted);
    // Added after a failed link and a retry: still the first save of this deliverable for the user.
    if (deliverable === undefined) notifySuccess('Deliverable added.');
    onClose();
  }

  async function setArchived(next: boolean): Promise<boolean> {
    if (!live) return false;
    const result = await action.run(
      () => ops.updateDeliverable(client, live.id, live.version, { archived_at: next ? new Date().toISOString() : null }),
      undefined,
      next ? 'Couldn’t archive:' : 'Couldn’t restore:',
    );
    if (result) cacheDeliverable(workspace.id, result.status === 'saved' ? result.row : result.current);
    refresh('project_deliverables');
    if (!result) return false;
    if (result.status === 'conflict') {
      notifyProblem({ kind: 'conflict', message: 'Someone changed this deliverable meanwhile. Try again.' });
      return false;
    }
    notifySuccess(next ? 'Deliverable archived.' : 'Deliverable restored.');
    onClose();
    return true;
  }

  const dialogTitle = !live ? 'New deliverable' : readOnly ? live.title : 'Edit deliverable';

  return (
    <>
    <Dialog
      open
      onClose={onClose}
      title={dialogTitle}
      size="lg"
      dismissible={!action.pending}
      footerStart={
        live && canManage ? (
          archivedRow ? (
            <Button onClick={() => void setArchived(false)} disabled={action.pending}>
              Restore
            </Button>
          ) : (
            <Button variant="ghost" onClick={() => setArchiving(true)} disabled={action.pending}>
              Archive…
            </Button>
          )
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
              {live ? (conflict ? 'Save over their changes' : 'Save') : 'Add deliverable'}
            </Button>
          </>
        )
      }
    >
      <div className="web-deliverable">
        <form className="web-form" onSubmit={(e) => void submit(e)} noValidate>
          {archivedRow ? (
            <Banner tone="neutral" title="Archived">
              {canManage ? 'Read-only while archived. Restore it to make changes.' : 'Archived deliverables are read-only.'}
            </Banner>
          ) : archivedProject ? (
            <Banner tone="neutral">{ARCHIVED_HINT}</Banner>
          ) : live && !canWork ? (
            <Banner tone="neutral">Only the responsible member, the project lead or an owner or admin can change this deliverable.</Banner>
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
              {`Current values: “${conflict.title}”, ${DELIVERABLE_STATUS_LABEL[conflict.status]}. Saving now keeps their version, with the fields you changed.`}
            </Banner>
          ) : null}
          <Field label="Title" htmlFor="deliverable-title" error={titleError}>
            <TextInput
              id="deliverable-title"
              value={shown.title}
              autoFocus={!readOnly}
              readOnly={readOnly}
              invalid={Boolean(titleError)}
              onChange={(e) => setTitle(e.currentTarget.value)}
            />
          </Field>
          <div className="web-form__grid">
            <Field label="Status" htmlFor="deliverable-status">
              <Select
                id="deliverable-status"
                value={shown.status}
                disabled={readOnly}
                options={DELIVERABLE_STATUSES.map((s) => ({ value: s, label: DELIVERABLE_STATUS_LABEL[s] }))}
                onChange={setStatus}
              />
            </Field>
            <Field label="Due date" htmlFor="deliverable-due">
              <DateInput id="deliverable-due" value={shown.due_date} onChange={setDueDate} disabled={readOnly} />
            </Field>
            <Field label="Responsible" htmlFor="deliverable-owner" hint={!canManage && !readOnly ? 'The project lead or an owner or admin reassigns it.' : undefined}>
              <MemberSelect id="deliverable-owner" members={members} value={shown.owner_id} onChange={setOwnerId} noneLabel="No one" disabled={readOnly || !canManage} />
            </Field>
            <Field label="Milestone" htmlFor="deliverable-milestone">
              <Select
                id="deliverable-milestone"
                value={shown.milestone_id ?? NO_MILESTONE}
                disabled={readOnly || !canManage}
                options={[{ value: NO_MILESTONE, label: 'No milestone' }, ...milestoneOptions]}
                onChange={(next) => setMilestoneId(next === NO_MILESTONE ? null : next)}
              />
            </Field>
          </div>
          <Field
            label="Delivery link"
            htmlFor="deliverable-link"
            error={linkError}
            hint={readOnly ? undefined : 'Optional: where the client finds it (a web address). Nothing is uploaded or fetched.'}
          >
            {readOnly ? (
              live?.delivery_url ? (
                <ExternalLink url={live.delivery_url} />
              ) : (
                <span className="web-muted">None</span>
              )
            ) : (
              <TextInput
                id="deliverable-link"
                type="url"
                inputMode="url"
                placeholder="https://"
                value={link}
                invalid={Boolean(linkError)}
                onChange={(e) => setLink(e.currentTarget.value)}
              />
            )}
          </Field>
          <Field label="Description" htmlFor="deliverable-description" error={descriptionError} hint="Can be shown in a client report when you include descriptions.">
            <textarea
              id="deliverable-description"
              className="sp-input web-textarea"
              rows={3}
              readOnly={readOnly}
              value={shown.description}
              onChange={(e) => setDescription(e.currentTarget.value)}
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
        {live ? (
          <div className="web-deliverable__side">
            <Checklist deliverable={live} items={(plan?.items ?? []).filter((i) => i.deliverable_id === live.id)} editable={canWork} />
            <History projectId={project.id} deliverable={live} />
          </div>
        ) : null}
      </div>
    </Dialog>
    {/* A sibling, not a child: the confirmation opens above the deliverable's dialog. */}
    <ConfirmDialog
      open={archiving}
      title={live ? `Archive “${live.title}”?` : 'Archive deliverable?'}
      confirmLabel="Archive"
      onClose={() => setArchiving(false)}
      onConfirm={() => setArchived(true)}
    >
      <p className="web-dialog-text">It leaves the list, progress and deadlines and can’t be added to new client reports. Its checklist and history are kept; you can restore it.</p>
    </ConfirmDialog>
    </>
  );
}

/** The internal delivery checklist: never part of a client report. Saved item by item. */
function Checklist({ deliverable, items, editable }: { deliverable: Deliverable; items: readonly DeliverableItem[]; editable: boolean }) {
  const { client, workspace, user } = useWorkspace();
  const refresh = useRefresh();
  const action = useAction();
  const draftId = useDraftId();
  const [draft, setDraft] = useState('');
  const progress = checklistProgress(items);

  async function add(event: FormEvent) {
    event.preventDefault();
    const error = validateName(draft, 'A checklist item', 200);
    if (error) {
      if (draft.length > 0) notifyProblem({ kind: 'invalid', message: error });
      return;
    }
    const position = items.reduce((max, i) => Math.max(max, i.position), -1) + 1;
    const created = await action.run(
      () => ops.addDeliverableItem(client, { workspaceId: workspace.id, deliverableId: deliverable.id, title: draft.trim(), position }, user.id, draftId.id()),
      undefined,
      'Couldn’t add the item:',
    );
    if (created) {
      draftId.done();
      setDraft('');
    }
    refresh('project_deliverable_items');
  }

  return (
    <section className="web-section" aria-label="Delivery checklist">
      <h3 className="web-section__title">
        Delivery checklist {progress.total > 0 ? <span className="web-section__count">{`${progress.done}/${progress.total}`}</span> : null}
      </h3>
      <ProgressBar progress={progress} label="Checklist done" />
      {items.length === 0 ? <p className="web-muted">{editable ? 'Steps to check before handing it over. Internal only.' : 'No checklist.'}</p> : null}
      <ul className="web-checklist">
        {items.map((item) => (
          <li key={item.id} className="web-checklist__item">
            <Checkbox
              checked={item.done}
              disabled={!editable}
              label={<span className={item.done ? 'web-done' : undefined}>{item.title}</span>}
              onChange={(next) =>
                void action
                  .run(() => ops.updateDeliverableItem(client, item.id, { done: next }), undefined, 'Couldn’t update the item:')
                  .then(() => refresh('project_deliverable_items'))
              }
            />
            {editable ? (
              <button
                type="button"
                className="web-icon-button"
                aria-label={`Remove “${item.title}”`}
                onClick={() =>
                  void action
                    .run(() => ops.deleteDeliverableItem(client, item.id), undefined, 'Couldn’t remove the item:')
                    .then(() => refresh('project_deliverable_items'))
                }
              >
                <IconTrash size={12} />
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {editable ? (
        <form className="web-inline-form" onSubmit={(e) => void add(e)}>
          <TextInput inputSize="sm" placeholder="Add a checklist item" aria-label="New checklist item" value={draft} onChange={(e) => setDraft(e.currentTarget.value)} />
          <Button size="sm" type="submit" pending={action.pending} disabled={!draft.trim()}>
            Add
          </Button>
        </form>
      ) : null}
    </section>
  );
}

/** Status changes, schedule changes and archiving of this deliverable, oldest first. */
function History({ projectId, deliverable }: { projectId: string; deliverable: Deliverable }) {
  const { memberName } = useWorkspace();
  const history = useSubjectActivity(projectId, deliverable.id);
  const events = deliverableHistory(history.data ?? [], deliverable.id);
  return (
    <section className="web-section" aria-label="History">
      <h3 className="web-section__title">History</h3>
      {history.problem ? <ProblemBanner problem={history.problem} onRetry={() => void history.reload()} /> : null}
      {history.data === undefined && !history.problem ? (
        <LoadingRows rows={2} label="Loading history" />
      ) : events.length === 0 ? (
        <p className="web-muted">No changes recorded yet.</p>
      ) : (
        <ol className="web-timeline">
          {events.map((event) => (
            <li key={event.id} className="web-timeline__item">
              <span>{`${event.actor_id ? memberName(event.actor_id) : 'Someone'} ${describeActivity(event, (d) => formatDay(d))}`}</span>
              <time className="web-muted" dateTime={event.created_at}>
                {formatWhen(event.created_at)}
              </time>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
