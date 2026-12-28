/** The setup checklist on the Overview: its steps, and what each says from the rows that exist. */

import type { SetupTask } from '@studio-pulse/ui';

import { formatDay, todayKey } from './format';
import { canManageProjects } from './model';
import type { WorkspaceInfo } from './model';

interface Dated {
  readonly created_at: string;
}

export interface SetupFacts {
  readonly workspace: Pick<WorkspaceInfo, 'name' | 'role'>;
  /** Left out while it isn't known. */
  readonly createdAt?: string | null | undefined;
  readonly members: number;
  /** Invitations not answered yet. Left out while that isn't known. */
  readonly invited?: number | undefined;
  readonly projects: readonly Dated[];
  readonly tasks: readonly Dated[];
  readonly notes: readonly Dated[];
  /** This person's own time has reached the workspace. */
  readonly hasTime: boolean;
}

export type SetupActions = Readonly<Record<'invite' | 'project' | 'task' | 'note', () => void>>;

/** Where this browser remembers that the checklist was hidden. */
export function gettingStartedKey(userId: string, workspaceId: string): string {
  return `studio-pulse:getting-started-hidden:${userId}:${workspaceId}`;
}

/** Where this browser remembers which steps were skipped. */
export function skippedKey(userId: string, workspaceId: string): string {
  return `studio-pulse:getting-started-skipped:${userId}:${workspaceId}`;
}

export function parseHidden(text: string | null): boolean {
  return text === 'true';
}

/** Members can't invite people or create projects, so their list leaves those two out. */
export function setupTasks(facts: SetupFacts, actions: SetupActions): SetupTask[] {
  const { workspace, projects, tasks, notes } = facts;
  const manage = canManageProjects(workspace.role);
  return [
    { id: 'workspace', title: 'Create the workspace', detail: workspace.name, done: true, when: day(facts.createdAt) },
    ...(manage
      ? [
          {
            id: 'team',
            optional: true,
            title: 'Invite your team',
            detail: teamDetail(facts.members, facts.invited ?? 0),
            done: facts.members > 1,
            // Once someone is invited the next step is theirs, so the list moves on to the others.
            action: facts.invited ? undefined : { label: 'Invite', onSelect: actions.invite },
          },
          {
            id: 'project',
            optional: true,
            title: 'Create the first project',
            detail: projects.length ? count(projects.length, 'project') : 'For a client or a piece of work.',
            done: projects.length > 0,
            when: firstDay(projects),
            action: { label: 'New project', onSelect: actions.project },
          },
        ]
      : []),
    {
      id: 'task',
      optional: true,
      title: 'Add a task',
      detail: tasks.length ? count(tasks.length, 'task') : 'Everyone in the workspace sees it.',
      done: tasks.length > 0,
      when: firstDay(tasks),
      action: { label: 'New task', onSelect: actions.task },
    },
    {
      id: 'note',
      optional: true,
      title: 'Write a note',
      detail: notes.length ? count(notes.length, 'note') : 'It stays private until you share it.',
      done: notes.length > 0,
      when: firstDay(notes),
      action: { label: 'New note', onSelect: actions.note },
    },
    {
      id: 'desktop',
      optional: true,
      title: 'Connect the desktop app',
      detail: facts.hasTime
        ? 'Your tracked time is in this workspace.'
        : `Sign in to it with this account, then choose ${workspace.name} on your profile.`,
      done: facts.hasTime,
    },
  ];
}

function teamDetail(members: number, invited: number): string {
  const pending = `${count(invited, 'invitation')} pending`;
  if (members > 1) return invited > 0 ? `${members} members, ${pending}` : `${members} members`;
  return invited > 0 ? `${pending}. Invite more people in Settings › Workspace.` : 'They see the projects, tasks and shared notes here.';
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function day(iso: string | null | undefined): string | undefined {
  return iso ? formatDay(todayKey(Date.parse(iso))) : undefined;
}

/** The day of the earliest one there is. */
function firstDay(rows: readonly Dated[]): string | undefined {
  return day(rows.map((row) => row.created_at).sort()[0]);
}
