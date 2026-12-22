import '@studio-pulse/ui/sidebar.css';
import { useEffect, useState } from 'react';
import {
  BrandMark, IconApps, IconBell, IconChart, IconCheck, IconChevronDown, IconClock, IconLock,
  IconNotes, IconPlus, IconProjects, IconSearch, IconSettings, IconSignOut, IconTasks, Menu, NotificationBell,
} from '@studio-pulse/ui';
import { Avatar } from '../components/common';
import { ProjectDialog } from '../components/ProjectForm';
import { NewTaskDialog } from '../components/TaskForm';
import { canManageProjects, isOpenTask, noteTitle, ROLE_LABEL } from '../lib/model';
import { formatRoute, type Section } from '../lib/router';
import type { ConnectionState } from '../lib/realtime';
import type { SavedView } from '../lib/analytics';
import { useNewNote } from './useNewNote';
import { useNotes, useProjects, useTasks, useWorkspace } from './workspace';
import { SidebarActivity } from './SidebarActivity';
import { WorkspaceSearch } from './WorkspaceSearch';

const pages = [
  { label: 'Overview', icon: IconApps, route: { name: 'overview' } },
  { label: 'Projects', icon: IconProjects, route: { name: 'projects' } },
  { label: 'Tasks', icon: IconTasks, route: { name: 'tasks', view: 'mine' } },
  { label: 'Notes', icon: IconNotes, route: { name: 'notes', id: null } },
  { label: 'Time', icon: IconClock, route: { name: 'time' } },
  { label: 'Analytics', icon: IconChart, route: { name: 'analytics' } },
  { label: 'Notifications', icon: IconBell, route: { name: 'notifications' } },
  { label: 'Automation', icon: IconSettings, route: { name: 'automation' } },
] as const;

interface SidebarProps {
  section: Section;
  connection: ConnectionState;
  unread: number | undefined;
  reports: readonly SavedView[];
  openReport: (id: string | null) => void;
}

export function Sidebar({ section, connection, unread, reports, openReport }: SidebarProps) {
  const { workspace, workspaces, selectWorkspace, user, nav, signOut } = useWorkspace();
  const projects = useProjects();
  const tasks = useTasks();
  const notes = useNotes();
  const newNote = useNewNote();
  const [dialog, setDialog] = useState<'search' | 'task' | 'project' | null>(null);
  const close = () => setDialog(null);
  const pinned = notes.data?.filter((note) => note.pinned && !note.archived_at) ?? [];
  const counts: Partial<Record<Section, [number | undefined, string]>> = {
    projects: [projects.data?.filter((p) => p.status === 'active').length, 'active projects'],
    tasks: [tasks.data?.filter((t) => t.assignee_id === user.id && isOpenTask(t)).length, 'open tasks assigned to you'],
    notifications: [unread, 'unread notifications'],
  };

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'k') return;
      if (event.defaultPrevented || document.querySelector('dialog[open], [role="menu"]')) return;
      event.preventDefault();
      setDialog('search');
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);

  return (
    <>
      <aside className="web-sidebar" aria-label="Workspace">
        <div className="web-sidebar__scroll">
          <div className="web-brand">
            <BrandMark size={29} />
            <div className="web-brand__text">
              <span className="web-brand__name">Studio Pulse</span>
              {workspaces.length > 1 ? (
                <Menu aria-label="Workspace" items={workspaces.map((w) => ({
                  id: w.id, label: w.name, icon: w.id === workspace.id ? <IconCheck size={14} /> : null,
                  onSelect: () => selectWorkspace(w.id),
                }))} trigger={(props) => (
                  <button type="button" {...props} className="web-brand__workspace" aria-label={`Switch workspace: ${workspace.name}`}>
                    <span>{workspace.name}</span><IconChevronDown size={13} />
                  </button>
                )} />
              ) : <span className="web-brand__workspace" title={workspace.name}>{workspace.name}</span>}
            </div>
            <Menu aria-label="Create" placement="bottom-end" items={[
              { id: 'task', icon: <IconTasks size={16} />, label: 'New task', onSelect: () => setDialog('task') },
              { id: 'note', icon: <IconLock size={16} />, label: 'New private note', disabled: newNote.pending, onSelect: () => void newNote.create() },
              ...(canManageProjects(workspace.role) ? [
                { id: 'project', icon: <IconProjects size={16} />, label: 'New project', onSelect: () => setDialog('project') },
              ] : []),
            ]} trigger={(props) => (
              <button type="button" {...props} className="web-side-square" title="Quick create" aria-label="Quick create"><IconPlus size={18} /></button>
            )} />
          </div>
          <button className="web-find" type="button" aria-keyshortcuts="Control+k Meta+k" onClick={() => setDialog('search')}>
            <IconSearch size={16} />Search workspace
            <kbd aria-hidden="true">{typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
          </button>
          <SidebarActivity />
          <nav className="web-nav" aria-label="Sections">
            {pages.map(({ route, label, icon: Icon }) => {
              const [count, description] = counts[route.name] ?? [];
              return (
                <a className="web-nav__item" key={route.name} href={formatRoute(route)}
                  aria-current={route.name === section ? 'page' : undefined}
                  onClick={(event) => {
                    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    nav.navigate(route);
                  }}>
                  {route.name === 'notifications'
                    ? <NotificationBell key={workspace.id} count={unread} />
                    : <Icon size={18} />}{label}
                  {count ? <span className={route.name === 'notifications' ? 'web-nav__unread' : 'web-nav__count'}
                    title={`${count} ${description}`}>{count}<span className="sp-visually-hidden"> {description}</span></span> : null}
                </a>
              );
            })}
          </nav>

          <section className="web-shortcuts" aria-label="Pinned notes">
            <h2>Pinned notes
              <button type="button" title="Open Notes" aria-label="Open Notes" onClick={() => nav.navigate({ name: 'notes', id: null })}>
                <IconNotes size={15} />
              </button>
            </h2>
            {pinned.length ? pinned.slice(0, 3).map((note) => (
              <button className="web-shortcut web-shortcut--note" key={note.id} type="button"
                onClick={() => nav.navigate({ name: 'notes', id: note.id })}>
                <span>{noteTitle(note)}</span>
                {note.visibility === 'private' ? <IconLock size={14} /> : <span className="web-shortcut__tag">Shared</span>}
              </button>
            )) : (
              <button type="button" className="web-shortcut web-shortcut--empty" onClick={() => nav.navigate({ name: 'notes', id: null })}>
                {notes.problem ? 'Open Notes to retry' : notes.data ? 'Pin a note from Notes' : 'Loading notes…'}
              </button>
            )}
          </section>

          <section className="web-shortcuts" aria-label="Saved reports">
            <h2>Saved reports
              <button type="button" aria-label="Manage saved reports" title="Manage saved reports" onClick={() => openReport(null)}><IconPlus size={16} /></button>
            </h2>
            {reports.length ? reports.slice(-3).reverse().map((report) => (
              <button type="button" className="web-shortcut" key={report.id} onClick={() => openReport(report.id)}>
                <IconChart size={15} /><span>{report.name}</span>
                <span className="web-shortcut__tag">{report.view === 'mine' ? 'Me' : 'Team'}</span>
              </button>
            )) : (
              <button type="button" className="web-shortcut web-shortcut--empty" onClick={() => openReport(null)}>Save an analytics view</button>
            )}
          </section>
        </div>

        <div className="web-sidebar__footer">
          <div className="web-connection" data-connected={connection === 'Live'}>
            <span>Workspace updates</span><span>{connection}</span>
          </div>
          <div className="web-me">
            <Avatar name={user.displayName} size={34} />
            <div className="web-me__text">
              <span className="web-me__name">{user.displayName}</span>
              <span className="web-me__role">Workspace {ROLE_LABEL[workspace.role].toLowerCase()}</span>
            </div>
            <Menu aria-label="Account" placement="top-start"
              items={[
                { id: 'preferences', label: 'Notification settings', icon: <IconBell size={15} />, onSelect: () => nav.navigate({ name: 'automation' }) },
                { id: 'sign-out', label: 'Sign out', icon: <IconSignOut size={15} />, onSelect: () => void signOut() },
              ]} trigger={(props) => (
                <button type="button" {...props} className="web-side-square" aria-label="Account menu">
                  <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                    <path d="M2 6h3m4 0h9M2 14h9m4 0h3" /><circle cx="7" cy="6" r="2" /><circle cx="13" cy="14" r="2" />
                  </svg>
                </button>
              )} />
          </div>
        </div>
      </aside>
      {dialog === 'search' && <WorkspaceSearch pages={pages} reports={reports} openReport={openReport} onClose={close} />}
      {dialog === 'task' && <NewTaskDialog open onClose={close} projects={projects.data ?? []} />}
      {dialog === 'project' && <ProjectDialog open onClose={close} onSaved={(p) => nav.navigate({ name: 'project', id: p.id })} />}
    </>
  );
}
