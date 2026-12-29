/** The setup checklist at the top of the Overview, until everything on it is done or it is hidden. */

import type { ReactNode } from 'react';
import { Card, parseSkipped, SetupChecklist, usePreference, withoutSkipped } from '@studio-pulse/ui';

import { useNewNote } from '../app/useNewNote';
import { keys, useMembersQuery, useNotes, useProjects, useTasks, useWorkspace } from '../app/workspace';
import { LoadingRows } from '../components/common';
import * as api from '../lib/api';
import { gettingStartedKey, parseHidden, setupTasks, skippedKey } from '../lib/gettingStarted';
import type { SetupActions, SetupFacts } from '../lib/gettingStarted';
import { canManageProjects } from '../lib/model';
import { listPendingInvitations, workspaceCreatedAt } from '../lib/settings';
import { useQuery } from '../lib/store';

export function GettingStarted({ instead = null, children, onNewProject, onNewTask }: {
  /** Shown when there is no checklist to show. */
  instead?: ReactNode;
  /** The rest of the page. It waits for the checklist, which would otherwise push it down under the pointer. */
  children?: ReactNode;
  onNewProject: () => void;
  onNewTask: () => void;
}) {
  const { client, user, workspace, nav } = useWorkspace();
  const [hidden, setHidden] = usePreference(gettingStartedKey(user.id, workspace.id), parseHidden);
  const [skipped, setSkipped] = usePreference(skippedKey(user.id, workspace.id), parseSkipped);
  const newNote = useNewNote();
  const members = useMembersQuery(client, workspace.id);
  const projects = useProjects();
  const tasks = useTasks();
  const notes = useNotes();
  // One session is enough to tell that the desktop app uploads here.
  const time = useQuery(hidden ? null : `ws:${workspace.id}:time:mine:any`, () =>
    api.listMyTime(client, {
      workspaceId: workspace.id, userId: user.id, fromIso: new Date(0).toISOString(), toIso: new Date().toISOString(), limit: 1,
    }),
  );

  const actions: SetupActions = {
    invite: () => nav.navigate({ name: 'settings', tab: 'workspace' }),
    project: onNewProject,
    task: onNewTask,
    note: () => void newNote.create(),
  };
  const facts: SetupFacts | null = !hidden && members.data && projects.data && tasks.data && notes.data && time.data
    ? { workspace, members: members.data.length, projects: projects.data, tasks: tasks.data, notes: notes.data, hasTime: time.data.length > 0 }
    : null;

  // Read only when there is a checklist to show them in. Without them it just says less.
  const unfinished = facts !== null && withoutSkipped(setupTasks(facts, actions), skipped).length > 0;
  const created = useQuery(unfinished ? keys.created(workspace.id) : null, () => workspaceCreatedAt(client, workspace.id));
  const invited = canManageProjects(workspace.role);
  const invitations = useQuery(unfinished && invited ? keys.invitations(workspace.id) : null, () => listPendingInvitations(client, workspace.id));

  const waiting = [created, ...(invited ? [invitations] : [])].some((query) => query.data === undefined && !query.problem);
  if (unfinished && !waiting) {
    return (
      <>
        <SetupChecklist
          title="Getting started"
          tasks={withoutSkipped(setupTasks({ ...facts, createdAt: created.data, invited: invitations.data?.length }, actions), skipped)}
          onHide={() => setHidden(() => true)}
          onSkip={(id) => setSkipped((ids) => [...ids, id])}
        />
        {children}
      </>
    );
  }

  const failed = [members, projects, tasks, notes, time].some((query) => query.data === undefined && query.problem);
  const pending = !hidden && !failed && (facts === null || unfinished);
  return pending ? <Card><LoadingRows label="Loading your workspace" /></Card> : <>{instead}{children}</>;
}
