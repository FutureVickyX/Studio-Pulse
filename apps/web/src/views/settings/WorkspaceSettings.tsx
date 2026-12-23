import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { BrandMark, Button, CopyText, Dialog, Field, IconTrash, PanelRow, Select, Separator, SplitPanel, TextInput } from '@studio-pulse/ui';

import { keys, refreshTable, useProjects, useTasks, useWorkspace } from '../../app/workspace';
import { useAction } from '../../components/common';
import { notifyProblem, notifySuccess } from '../../components/notices';
import { asProblem } from '../../lib/errors';
import { formatLongDate } from '../../lib/format';
import { initials, ROLE_LABEL, validateName } from '../../lib/model';
import type { WorkspaceInfo } from '../../lib/model';
import { deleteWorkspace, renameWorkspace, setTimeEntryVisibility, workspaceCreatedAt } from '../../lib/settings';
import type { Visibility } from '../../lib/settings';
import { setQueryData, useQuery } from '../../lib/store';
import { Fact, SaveActions } from './parts';
import { PeopleCard } from './PeopleCard';

/** Who can read time entries, as the database enforces it. */
export const VISIBILITY: Readonly<Record<Visibility, { readonly label: string; readonly note: string }>> = {
  private: {
    label: 'Private to each person',
    note: 'Everyone sees only their own time. That includes owners and admins.',
  },
  admins: {
    label: 'Owners and admins',
    note: 'Owners and admins see all time uploaded to this workspace, including older time, time from people who have left, and what someone is working in right now. Members see only their own.',
  },
};

const visibilityOptions = (['private', 'admins'] as const).map((value) => ({ value, label: VISIBILITY[value].label }));

/** What deleting takes away. Counts are left out until they are known. */
export function deletionSummary({ projects, tasks, people }: {
  projects: number | undefined;
  tasks: number | undefined;
  people: number;
}): string {
  const count = (value: number, one: string) => `${value} ${one}${value === 1 ? '' : 's'}`;
  const known = [
    ...(projects ? [count(projects, 'project')] : []),
    ...(tasks ? [count(tasks, 'task')] : []),
  ];
  const what = projects === undefined || tasks === undefined ? ['every project and task'] : known;
  return `Removes ${[...what, 'every note', 'every client report'].join(', ')} and all uploaded time${people > 1 ? ', for everyone' : ''}. `
    + 'Report links sent to clients stop working.';
}

export function WorkspaceSettings() {
  return (
    <>
      <WorkspacePanel />
      <PeopleCard />
    </>
  );
}

function WorkspacePanel() {
  const { client, user, workspace, members, reloadWorkspaces } = useWorkspace();
  const created = useQuery(keys.created(workspace.id), () => workspaceCreatedAt(client, workspace.id));
  const projects = useProjects();
  const tasks = useTasks();
  const id = useId();
  /** Null while the saved value is shown. */
  const [nameDraft, setName] = useState<string | null>(null);
  const [visibilityDraft, setVisibility] = useState<Visibility | null>(null);
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const isOwner = workspace.role === 'owner';
  const canRename = workspace.role !== 'member';
  const name = nameDraft ?? workspace.name;
  const visibility = visibilityDraft ?? workspace.timeEntryVisibility;
  const nameChanged = name.trim() !== workspace.name;
  const visibilityChanged = visibility !== workspace.timeEntryVisibility;
  const problem = validateName(name, 'The workspace name', 80);
  const error = touched ? problem : null;
  const summary = deletionSummary({ projects: projects.data?.length, tasks: tasks.data?.length, people: members.length });

  function reset() {
    setName(null);
    setVisibility(null);
    setTouched(false);
    // Save and Cancel are about to go, with the focus.
    document.getElementById(`${id}-name`)?.focus();
  }

  /** The saved value shows at once, wherever the workspace is named. */
  function keep(patch: Partial<WorkspaceInfo>) {
    setQueryData<WorkspaceInfo[]>(`user:${user.id}:workspaces`, (list) =>
      list.map((w) => (w.id === workspace.id ? { ...w, ...patch } : w)));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (pending || !(nameChanged || visibilityChanged)) return;
    setTouched(true);
    if (problem) return document.getElementById(`${id}-name`)?.focus();
    setPending(true);
    let renamed = false;
    try {
      if (nameChanged) {
        await renameWorkspace(client, workspace.id, name);
        keep({ name: name.trim() });
        setName(null);
        renamed = true;
      }
      if (visibilityChanged) {
        await setTimeEntryVisibility(client, workspace.id, visibility);
        keep({ timeEntryVisibility: visibility });
        refreshTable(workspace.id, 'time');
      }
      notifySuccess('Workspace saved.');
      reset();
    } catch (caught) {
      notifyProblem(asProblem(caught), renamed
        ? 'The name was saved, but who can see tracked time wasn’t changed:'
        : 'Couldn’t save the workspace:');
    } finally {
      setPending(false);
    }
    void reloadWorkspaces();
  }

  return (
    <>
      <SplitPanel
        aria-label="Workspace"
        side={
          <>
            <div className="web-preview">
              <p className="web-preview__label">In the sidebar</p>
              <div className="web-side-card">
                <span className="web-side-logo"><BrandMark size={16} /></span>
                <span className="web-side-text">
                  <span className="web-side-name">Studio Pulse</span>
                  <span className="web-side-detail">{name.trim() || workspace.name}</span>
                </span>
              </div>
            </div>
            <Separator />
            <dl className="web-facts">
              <Fact label="Your role">{ROLE_LABEL[workspace.role]}</Fact>
              {created.data ? <Fact label="Created">{formatLongDate(created.data)}</Fact> : null}
              <Fact label="Workspace ID"><CopyText value={workspace.id} label="workspace ID" /></Fact>
            </dl>
          </>
        }
        footer={isOwner ? (
          <PanelRow title="Delete workspace" note={summary}>
            <Button variant="danger" icon={<IconTrash size={16} />} onClick={() => setDeleting(true)}>Delete workspace</Button>
          </PanelRow>
        ) : null}
      >
        <form id={`${id}-form`} className="web-form web-settings__form" noValidate onSubmit={(event) => void save(event)}>
          <div className="web-identity">
            <span className="web-identity__tile" aria-hidden="true">{initials(name.trim() || workspace.name)}</span>
            {canRename ? (
              <Field label="Workspace name" htmlFor={`${id}-name`} error={error} errorId={`${id}-error`}>
                <TextInput id={`${id}-name`} autoComplete="off" value={name} readOnly={pending} invalid={Boolean(error)}
                  aria-describedby={error ? `${id}-error` : undefined} onChange={(event) => setName(event.currentTarget.value)} />
              </Field>
            ) : (
              <dl className="web-facts">
                <Fact label="Workspace name" note="Owners and admins can change it.">{workspace.name}</Fact>
              </dl>
            )}
          </div>
          {isOwner ? (
            <Field label="Who can see tracked time" htmlFor={`${id}-visibility`}
              hint={<span id={`${id}-visibility-note`}>{VISIBILITY[visibility].note}{visibilityChanged ? ' This applies to everyone as soon as you save.' : null}</span>}>
              <Select<Visibility> id={`${id}-visibility`} value={visibility} options={visibilityOptions} disabled={pending}
                aria-describedby={`${id}-visibility-note`} onChange={setVisibility} />
            </Field>
          ) : (
            <dl className="web-facts">
              <Fact label="Who can see tracked time" note={`${VISIBILITY[visibility].note} Only an owner can change this.`}>
                {VISIBILITY[visibility].label}
              </Fact>
            </dl>
          )}
          {nameChanged || visibilityChanged ? <SaveActions form={`${id}-form`} pending={pending} onCancel={reset} /> : null}
        </form>
      </SplitPanel>
      {deleting ? <DeleteDialog summary={summary} onClose={() => setDeleting(false)} /> : null}
    </>
  );
}

function DeleteDialog({ summary, onClose }: { summary: string; onClose: () => void }) {
  const { client, user, workspace, members, nav, reloadWorkspaces } = useWorkspace();
  const { run, pending } = useAction();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState('');
  // Repeated spaces look like one on the page.
  const tidy = (name: string) => name.trim().replace(/\s+/g, ' ');
  const matches = tidy(typed) === tidy(workspace.name);

  useEffect(() => input.current?.focus(), []);

  async function remove(event: FormEvent) {
    event.preventDefault();
    if (!matches) return;
    const deleted = await run(async () => {
      await deleteWorkspace(client, workspace.id);
      return true;
    }, `${workspace.name} was deleted.`, 'Couldn’t delete the workspace:');
    if (!deleted) return;
    nav.navigate({ name: 'overview' });
    // Taken off the list first: the page must leave it even if reading the list again fails.
    setQueryData<WorkspaceInfo[]>(`user:${user.id}:workspaces`, (list) => list.filter((w) => w.id !== workspace.id));
    await reloadWorkspaces();
  }

  return (
    <Dialog open title={`Delete ${workspace.name}?`} onClose={onClose} dismissible={!pending}
      footer={
        <>
          <Button onClick={onClose} disabled={pending}>Cancel</Button>
          <Button type="submit" form={id} variant="danger" disabled={!matches} pending={pending}>Delete workspace</Button>
        </>
      }>
      <form id={id} className="web-form" noValidate onSubmit={(event) => void remove(event)}>
        <p>
          {summary} {members.length > 1 ? 'That includes what your teammates have here, even their private notes. ' : null}
          <strong>This can’t be undone.</strong>
        </p>
        <p className="sp-muted">Time tracked with the desktop app stays on each person’s computer.</p>
        <Field label={`Type ${workspace.name} to confirm`} htmlFor={`${id}-name`}>
          <TextInput ref={input} id={`${id}-name`} autoComplete="off" spellCheck={false} value={typed} readOnly={pending}
            onChange={(event) => setTyped(event.currentTarget.value)} />
        </Field>
      </form>
    </Dialog>
  );
}
