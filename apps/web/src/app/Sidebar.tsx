import '@studio-pulse/ui/sidebar.css';
import { useEffect, useState } from 'react';
import {
  IconApps, IconBell, IconChart, IconClock, IconLock, IconMore, IconNotes, IconPlus, IconProjects, IconRefresh, IconSearch,
  IconSettings, IconSignOut, IconTasks, IconUser, isSidebarShortcut, isTypingTarget, Menu,
  Separator, shortcutHint, SidebarFrame, SidebarNav, SidebarProfile, SidebarTip,
} from '@studio-pulse/ui';
import type { MenuItem, NavItem, NavSubItem, SidebarControls } from '@studio-pulse/ui';
import { ProjectDialog } from '../components/ProjectForm';
import { NewTaskDialog } from '../components/TaskForm';
import { canManageProjects, compareNotes, initials, isOpenTask, noteTitle, ROLE_LABEL } from '../lib/model';
import type { Note, Project } from '../lib/model';
import { formatRoute, sectionOf, SETTINGS_TABS, SETTINGS_TAB_LABEL, type Route, type Section } from '../lib/router';
import type { ConnectionState } from '../lib/realtime';
import type { SavedView } from '../lib/analytics';
import { useNewNote } from './useNewNote';
import { useNotes, useProjects, useTasks, useWorkspace } from './workspace';
import { SidebarActivity } from './SidebarActivity';
import { WorkspaceSearch } from './WorkspaceSearch';

/** Every page. Notifications is listed in the profile menu instead of the navigation. */
const pages = [
  { label: 'Overview', icon: IconApps, route: { name: 'overview' } },
  { label: 'Projects', icon: IconProjects, route: { name: 'projects' } },
  { label: 'Tasks', icon: IconTasks, route: { name: 'tasks', view: 'mine' } },
  { label: 'Notes', icon: IconNotes, route: { name: 'notes', id: null } },
  { label: 'Time', icon: IconClock, route: { name: 'time' } },
  { label: 'Analytics', icon: IconChart, route: { name: 'analytics' } },
  { label: 'Notifications', icon: IconBell, route: { name: 'notifications' } },
  { label: 'Automation', icon: IconRefresh, route: { name: 'automation' } },
  { label: 'Settings', icon: IconSettings, route: { name: 'settings', tab: 'profile' } },
] as const;

/** For the search, which finds each settings page by its own name. */
const searchPages = [
  ...pages.filter((page) => page.route.name !== 'settings'),
  ...SETTINGS_TABS.map((tab) => ({ label: `${SETTINGS_TAB_LABEL[tab]} settings`, icon: IconSettings, route: { name: 'settings', tab } as const })),
];

/** At most this many pinned notes and active projects. */
const MAX_LISTED = 5;

export function activeProjects(projects: readonly Project[] = []): Project[] {
  return projects.filter((p) => p.status === 'active').sort(compareNotes).slice(0, MAX_LISTED);
}

export function pinnedNotes(notes: readonly Note[] = []): Note[] {
  return notes.filter((n) => n.pinned && !n.archived_at).sort(compareNotes).slice(0, MAX_LISTED);
}

export function profileItems({ unread, current, onNotifications, onAccount, onLogOut }: {
  unread: number | undefined;
  /** The notifications page is open. */
  current: boolean;
  onNotifications: () => void;
  onAccount: () => void;
  onLogOut: () => void;
}): MenuItem[] {
  return [
    {
      id: 'notifications', label: 'Notifications', icon: <IconBell />, current,
      hint: unread ? `${unread} unread` : undefined, onSelect: onNotifications,
    },
    { id: 'account', label: 'Account', icon: <IconUser />, onSelect: onAccount },
    { id: 'log-out', label: 'Log out', icon: <IconSignOut />, separated: true, onSelect: onLogOut },
  ];
}

interface SidebarProps {
  controls: SidebarControls;
  connection: ConnectionState;
  unread: number | undefined;
  reports: readonly SavedView[];
  openReport: (id: string | null) => void;
}

export function Sidebar({ controls, connection, unread, reports, openReport }: SidebarProps) {
  const { workspace, workspaces, selectWorkspace, user, nav, signOut } = useWorkspace();
  const projects = useProjects();
  const tasks = useTasks();
  const notes = useNotes();
  const newNote = useNewNote();
  const [dialog, setDialog] = useState<'search' | 'task' | 'project' | null>(null);
  const close = () => setDialog(null);
  const { collapsed, toggle } = controls;
  const { route } = nav.location;
  const section = sectionOf(route);

  const link = (to: Route) => ({ href: formatRoute(to), onSelect: () => nav.navigate(to) });
  const active = activeProjects(projects.data);
  // The project's own entry marks its page while it is listed; collapsed, that list is hidden.
  const listed = !collapsed && route.name === 'project' && active.some((p) => p.id === route.id);

  const count = (value: number | undefined, one: string, many: string) =>
    value ? { value, label: `${value} ${value === 1 ? one : many}` } : undefined;
  const counts: Partial<Record<Section, NavItem['count']>> = {
    projects: count(projects.data?.filter((p) => p.status === 'active').length, 'active project', 'active projects'),
    tasks: count(tasks.data?.filter((t) => t.assignee_id === user.id && isOpenTask(t)).length,
      'open task assigned to you', 'open tasks assigned to you'),
  };
  const subItems: Partial<Record<Section, { itemsLabel: string; items: NavSubItem[] }>> = {
    tasks: {
      itemsLabel: 'Task lists',
      items: (['mine', 'all'] as const).map((view) => ({
        id: `tasks/${view}`, label: view === 'mine' ? 'My tasks' : 'All tasks', ...link({ name: 'tasks', view }),
        current: route.name === 'tasks' && route.view === view,
      })),
    },
    notes: {
      itemsLabel: 'Pinned notes',
      items: pinnedNotes(notes.data).map((note) => ({
        id: note.id, label: noteTitle(note), ...link({ name: 'notes', id: note.id }),
        current: route.name === 'notes' && route.id === note.id,
        mark: note.visibility === 'private' ? { icon: <IconLock size={13} />, label: 'private' } : undefined,
      })),
    },
    analytics: {
      itemsLabel: 'Saved reports',
      items: reports.length ? [
        ...reports.slice(-3).reverse().map((report) => ({ id: report.id, label: report.name, onSelect: () => openReport(report.id) })),
        { id: 'manage-reports', label: 'Manage saved reports', onSelect: () => openReport(null) },
      ] : [],
    },
    settings: {
      itemsLabel: 'Settings pages',
      items: SETTINGS_TABS.map((tab) => ({
        id: `settings/${tab}`, label: SETTINGS_TAB_LABEL[tab], ...link({ name: 'settings', tab }),
        current: route.name === 'settings' && route.tab === tab,
      })),
    },
  };
  const main = pages.filter((page) => page.route.name !== 'notifications').map(({ route: to, label, icon: Icon }): NavItem => ({
    id: to.name, label, ...link(to), ...subItems[to.name], count: counts[to.name],
    icon: <Icon size={18} />,
    current: to.name === section && !(to.name === 'projects' && listed),
  }));

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('dialog[open], [role="menu"]')) return;
      if (isSidebarShortcut(event) && !isTypingTarget(event.target)) {
        event.preventDefault();
        toggle();
      } else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setDialog('search');
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [toggle]);

  return (
    <>
      <SidebarFrame
        controls={controls}
        workspace={{
          name: workspace.name,
          role: ROLE_LABEL[workspace.role],
          items: workspaces.length > 1 ? workspaces.map((w) => ({
            id: w.id, label: w.name, hint: ROLE_LABEL[w.role], checked: w.id === workspace.id,
            onSelect: () => selectWorkspace(w.id),
          })) : [],
        }}
        tools={
          <>
            <SidebarTip text={`Search workspace (${shortcutHint('K')})`}>
              <button className={collapsed ? 'web-side-square' : 'web-find'} type="button" aria-label="Search workspace"
                aria-keyshortcuts="Control+k Meta+k" onClick={() => setDialog('search')}>
                <IconSearch size={16} />
                {collapsed ? null : <>Search<kbd aria-hidden="true">{shortcutHint('K')}</kbd></>}
              </button>
            </SidebarTip>
            <Menu aria-label="Create" placement={collapsed ? 'bottom-start' : 'bottom-end'} items={[
              { id: 'task', icon: <IconTasks size={16} />, label: 'New task', onSelect: () => setDialog('task') },
              { id: 'note', icon: <IconLock size={16} />, label: 'New private note', disabled: newNote.pending, onSelect: () => void newNote.create() },
              ...(canManageProjects(workspace.role) ? [
                { id: 'project', icon: <IconProjects size={16} />, label: 'New project', onSelect: () => setDialog('project') },
              ] : []),
            ]} trigger={(props) => (
              <SidebarTip text="Quick create">
                <button type="button" {...props} className="web-side-square" title={collapsed ? undefined : 'Quick create'} aria-label="Quick create">
                  <IconPlus size={18} />
                </button>
              </SidebarTip>
            )} />
          </>
        }
        footer={
          <>
            <Connection state={connection} collapsed={collapsed} />
            <SidebarProfile
              avatar={initials(user.displayName)}
              name={user.displayName}
              email={user.email}
              unread={count(unread, 'unread notification', 'unread notifications')}
              items={profileItems({
                unread,
                current: section === 'notifications',
                onNotifications: () => nav.navigate({ name: 'notifications' }),
                onAccount: () => nav.navigate({ name: 'settings', tab: 'profile' }),
                onLogOut: () => void signOut(),
              })}
            />
          </>
        }
      >
        <SidebarActivity />
        <Separator />
        <SidebarNav label="Workspace" items={main} />
        {active.length > 0 && !collapsed && (
          <>
            <Separator />
            <SidebarNav label="Active projects" items={[
              ...active.map((project) => ({
                id: project.id, label: project.name, icon: <IconProjects size={18} />, ...link({ name: 'project', id: project.id }),
                current: route.name === 'project' && route.id === project.id,
              })),
              { id: 'all', label: 'All projects', icon: <IconMore size={18} />, ...link({ name: 'projects' }) },
            ]} />
          </>
        )}
      </SidebarFrame>
      {dialog === 'search' && <WorkspaceSearch pages={searchPages} reports={reports} openReport={openReport} onClose={close} />}
      {dialog === 'task' && <NewTaskDialog open onClose={close} projects={projects.data ?? []} />}
      {dialog === 'project' && <ProjectDialog open onClose={close} onSaved={(p) => nav.navigate({ name: 'project', id: p.id })} />}
    </>
  );
}

function Connection({ state, collapsed }: { state: ConnectionState; collapsed: boolean }) {
  const full = `Workspace updates: ${state}`;
  return (
    <SidebarTip text={full}>
      {collapsed ? (
        <div className="web-connection" data-connected={state === 'Live'} role="img" aria-label={full}><span className="web-connection__state" /></div>
      ) : (
        <div className="web-connection" data-connected={state === 'Live'}>
          <span>Workspace updates</span><span className="web-connection__state">{state}</span>
        </div>
      )}
    </SidebarTip>
  );
}
