/** Search and quick create: in the sidebar, and in the bar the desktop app shows instead of it. */

import { useEffect, useState } from 'react';
import {
  IconApps, IconBell, IconChart, IconClock, IconLock, IconNotes, IconPlus, IconProjects, IconRefresh, IconSearch, IconSettings,
  IconTasks, Kbd, Menu, shortcutHint, SidebarTip,
} from '@studio-pulse/ui';

import { ProjectDialog } from '../components/ProjectForm';
import { NewTaskDialog } from '../components/TaskForm';
import type { SavedView } from '../lib/analytics';
import { canManageProjects } from '../lib/model';
import { SETTINGS_TABS, SETTINGS_TAB_LABEL } from '../lib/router';
import { useNewNote } from './useNewNote';
import { useProjects, useWorkspace } from './workspace';
import { WorkspaceSearch } from './WorkspaceSearch';

/** Every page. Notifications is a panel, opened from the profile menu and the search. */
export const pages = [
  { label: 'Overview', icon: IconApps, route: { name: 'overview' } },
  { label: 'Projects', icon: IconProjects, route: { name: 'projects' } },
  { label: 'Tasks', icon: IconTasks, route: { name: 'tasks', view: 'mine' } },
  { label: 'Notes', icon: IconNotes, route: { name: 'notes', id: null } },
  { label: 'Time', icon: IconClock, route: { name: 'time' } },
  { label: 'Analytics', icon: IconChart, route: { name: 'analytics' } },
  { label: 'Automation', icon: IconRefresh, route: { name: 'automation' } },
  { label: 'Settings', icon: IconSettings, route: { name: 'settings', tab: 'profile' } },
] as const;

/** For the search, which finds each settings page by its own name. */
const searchPages = [
  ...pages.filter((page) => page.route.name !== 'settings'),
  ...SETTINGS_TABS.map((tab) => ({ label: `${SETTINGS_TAB_LABEL[tab]} settings`, icon: IconSettings, route: { name: 'settings', tab } as const })),
];

export interface ReportLinks {
  reports: readonly SavedView[];
  openReport: (id: string | null) => void;
}

/** The two buttons, and the dialogs they open: rendered apart, since the sidebar can be hidden while one is open. */
export function useWorkspaceTools({ reports, openReport }: ReportLinks, collapsed = false) {
  const { workspace, nav } = useWorkspace();
  const projects = useProjects();
  const newNote = useNewNote();
  const [dialog, setDialog] = useState<'search' | 'task' | 'project' | null>(null);
  const close = () => setDialog(null);

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('dialog[open], [role="menu"]')) return;
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setDialog('search');
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);

  const buttons = (
    <>
      <SidebarTip text={`Search workspace (${shortcutHint('K')})`}>
        <button className={collapsed ? 'web-side-square' : 'web-find'} type="button" aria-label="Search workspace"
          aria-keyshortcuts="Control+k Meta+k" onClick={() => setDialog('search')}>
          <IconSearch size={16} />
          {collapsed ? null : <>Search<Kbd>{shortcutHint('K')}</Kbd></>}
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
  );
  const dialogs = (
    <>
      {dialog === 'search' && <WorkspaceSearch pages={[
        ...searchPages.map(({ route: to, ...page }) => ({ ...page, open: () => nav.navigate(to) })),
        { label: 'Notifications', icon: IconBell, open: () => nav.showNotifications(true) },
      ]} reports={reports} openReport={openReport} onClose={close} />}
      {dialog === 'task' && <NewTaskDialog open onClose={close} projects={projects.data ?? []} />}
      {dialog === 'project' && <ProjectDialog open onClose={close} onSaved={(p) => nav.navigate({ name: 'project', id: p.id })} />}
    </>
  );
  return { buttons, dialogs };
}
