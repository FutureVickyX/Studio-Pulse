/** Sidebar navigation, the current page, the task panel and teammates' live changes. */

import { useEffect, useRef, useState } from 'react';
import { BellButton, BrandMark, IconButton, IconClose, IconMore, useAppearance, useApplyAppearance, useSidebar } from '@studio-pulse/ui';

import { WORKSPACE_SECTIONS } from '@studio-pulse/shared-types/embed';

import { browserStorage, readPreferences } from '../lib/analytics';
import { embedded, tellApp } from '../lib/embed';
import { APPEARANCE_KEY, SIDEBAR_KEY } from '../lib/preferences';
import { OnTheWebsite, WorkspaceBar } from './InApp';
import { Sidebar } from './Sidebar';
import type { Problem } from '../lib/errors';
import { watchWorkspace, type ConnectionState } from '../lib/realtime';
import { formatRoute, pageKey, sectionOf } from '../lib/router';
import type { Route } from '../lib/router';
import { useAutomationRefresh, useNotificationFeed } from './automation';
import { NotificationsPanel } from '../views/NotificationsPanel';
import { AutomationView } from '../views/AutomationView';
import { ProblemBanner } from '../components/common';
import { AnalyticsView, type ReportShortcut } from '../views/AnalyticsView';
import { NotesView } from '../views/NotesView';
import { OverviewView } from '../views/OverviewView';
import { ProjectDetailView } from '../views/ProjectDetailView';
import { ProjectsView } from '../views/ProjectsView';
import { TaskPanel } from '../views/TaskPanel';
import { TasksView } from '../views/TasksView';
import { TimeView } from '../views/TimeView';
import { SettingsView } from '../views/settings/SettingsView';
import { watchLive } from './live';
import { refreshTable, useWorkspace } from './workspace';

export function Shell({ membersProblem, onRetryMembers }: { membersProblem: Problem | null; onRetryMembers: () => void }) {
  const { client, workspace, user, nav } = useWorkspace();
  useAutomationRefresh();
  // Delivery is in-app only, so the unread count must stay visible when the sidebar is hidden (phone widths).
  const unread = useNotificationFeed().data?.unread;
  const { location } = nav;
  const { route, taskId, notifications } = location;
  const mainRef = useRef<HTMLElement>(null);
  const shownPage = useRef<{ page: string; route: string; panels: string } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const sidebar = useSidebar(SIDEBAR_KEY, { drawer: true });
  const [appearance] = useAppearance(APPEARANCE_KEY);
  useApplyAppearance(appearance);

  const [connection, setConnection] = useState<ConnectionState>(() => typeof navigator !== 'undefined' && !navigator.onLine ? 'Offline' : 'Connecting');
  const [reports, setReports] = useState(() => readPreferences(browserStorage(), user.id, workspace.id).presets);
  const [shortcut, setShortcut] = useState<ReportShortcut | null>(null);
  const openReport = (id: string | null) => {
    setShortcut({ id });
    nav.navigate({ name: 'analytics' });
  };

  useEffect(() => {
    if (!menuOpen) return;
    const wide = window.matchMedia('(min-width: 761px)');
    const close = () => setMenuOpen(false);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open], [role="menu"]')) return;
      close();
      document.querySelector<HTMLButtonElement>('.web-topbar button')?.focus();
    };
    wide.addEventListener('change', close);
    window.addEventListener('keydown', escape);
    return () => {
      wide.removeEventListener('change', close);
      window.removeEventListener('keydown', escape);
    };
  }, [menuOpen]);

  // Teammates' changes: refetch what is on screen.
  useEffect(() => watchWorkspace(client, workspace.id, (table) => refreshTable(workspace.id, table), setConnection), [client, workspace.id]);

  useEffect(() => watchLive(client, workspace.id, user.id), [client, workspace.id, user.id]);

  // The mobile menu closes on any navigation. A page (or the current one picked again) starts at
  // the top, but opening or closing a panel, which only changes what follows the ?, keeps the scroll,
  // and so does switching a project's tabs (the same page, see `pageKey`; ProjectDetailView brings
  // its tab bar back into view when the scroll has left it above).
  // Compared as strings: every hashchange parses a new route object.
  useEffect(() => {
    setMenuOpen(false);
    const page = { page: pageKey(location.route), route: formatRoute(location.route), panels: `${location.taskId} ${location.notifications}` };
    const previous = shownPage.current;
    shownPage.current = page;
    if (previous && previous.page === page.page && (previous.route !== page.route || previous.panels !== page.panels)) return;
    mainRef.current?.scrollTo({ top: 0 });
  }, [location]);

  // The desktop app marks the page in its own sidebar.
  const section = sectionOf(route);
  useEffect(() => tellApp({ type: 'page', section: WORKSPACE_SECTIONS.find((known) => known === section) ?? null }), [section]);

  const menu = (
    <>
      <header className="web-topbar">
        <IconButton label={menuOpen ? 'Close menu' : 'Open menu'} icon={menuOpen ? <IconClose size={16} /> : <IconMore size={16} />} onClick={() => setMenuOpen((v) => !v)} />
        <BrandMark size={18} />
        <span className="web-topbar__title">{workspace.name}</span>
        <BellButton key={workspace.id} count={unread} onClick={() => nav.showNotifications(true)} />
      </header>
      {menuOpen && <div className="web-menu-shade" aria-hidden="true" onClick={() => setMenuOpen(false)} />}
      <Sidebar controls={sidebar} unread={unread} connection={connection} reports={reports} openReport={openReport} />
    </>
  );
  return (
    <div className="web-shell" data-menu={menuOpen ? 'open' : 'closed'}
      {...(embedded ? { 'data-in-app': '' } : { 'data-sidebar': sidebar.collapsed ? 'collapsed' : 'expanded' })}>
      {embedded ? <WorkspaceBar unread={unread} reports={reports} openReport={openReport} /> : menu}
      <main className="web-main" ref={mainRef} inert={menuOpen} tabIndex={-1}>
        {membersProblem ? (
          <div className="web-page web-page--banner">
            <ProblemBanner problem={membersProblem} onRetry={onRetryMembers} title="Couldn’t load the team" />
          </div>
        ) : null}
        {route.name === 'analytics' ? (
          <AnalyticsView shortcut={shortcut} onConsumed={() => setShortcut(null)} onReports={setReports} />
        ) : <Page route={route} />}
      </main>
      {/* Before the task panel, so an address that opens both puts the task on top. */}
      <NotificationsPanel open={notifications} onClose={() => nav.showNotifications(false)} />
      {taskId ? <TaskPanel key={taskId} taskId={taskId} onClose={() => nav.openTask(null)} /> : null}
    </div>
  );
}

function Page({ route }: { route: Exclude<Route, { name: 'analytics' }> }) {
  switch (route.name) {
    case 'overview':
      return <OverviewView />;
    case 'projects':
      return <ProjectsView />;
    case 'project':
      return <ProjectDetailView key={route.id} projectId={route.id} tab={route.tab ?? 'overview'} />;
    case 'tasks':
      return <TasksView view={route.view} />;
    case 'notes':
      return <NotesView noteId={route.id} />;
    case 'time':
      return <TimeView />;
    case 'automation': return embedded ? <OnTheWebsite route={route} /> : <AutomationView/>;
    case 'settings': return embedded ? <OnTheWebsite route={route} /> : <SettingsView tab={route.tab} />;
  }
}
