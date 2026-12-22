import { useCallback, useEffect, useRef, useState } from 'react';
import type { Route, WorkspaceSection } from '@studio-pulse/shared-types';
import { isTypingTarget, useSidebar } from '@studio-pulse/ui';
import { ErrorBoundary } from '../components/common';
import { useTrackerActions } from '../hooks/useLive';
import { ShortcutsDialog } from './ShortcutsDialog';
import { Sidebar } from './Sidebar';
import { call, subscribe } from '../lib/api';
import { toCommandError } from '../lib/errors';
import { matchShortcut } from '../lib/keyboard';
import { isRoute, resolveNavigation, sectionOf, settingsTabOf } from '../lib/routes';
import { pauseAction } from '../lib/status';
import { trackerStatusStore } from '../lib/stores';
import { SIDEBAR_KEY } from '../lib/preferences';
import { HomeView } from '../views/HomeView';
import { SettingsView } from '../views/settings/SettingsView';
import { TimeView } from '../views/TimeView';

export function Shell() {
  const [route, setRoute] = useState<Route>('home');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const pauseActions = useTrackerActions();
  const sidebar = useSidebar(SIDEBAR_KEY);
  const { toggle: toggleSidebar } = sidebar;

  // Why the team workspace did not open, shown where the click was (a shortcut or a search result
  // counts as the sidebar) until the next attempt or page.
  const [linkError, setLinkError] = useState<{ message: string; from: 'sidebar' | 'page' } | null>(null);
  const linkErrorAt = (place: 'sidebar' | 'page') => (linkError?.from === place ? linkError.message : null);

  const navigate = useCallback((requested: Route) => {
    setLinkError(null);
    setRoute((current) => resolveNavigation(current, requested));
  }, []);

  // A new section starts at the top of the page.
  const section = sectionOf(route);
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [section]);

  // Rust → UI navigation (tray menu, "Open Studio Pulse" from the indicator).
  useEffect(
    () =>
      subscribe('app://navigate', (payload) => {
        if (isRoute(payload)) navigate(payload);
      }),
    [navigate],
  );

  // One path for the sidebar, Ctrl+2/3/4 and the links in Settings, so all report a failure the same
  // way (including "this build doesn't link to a team workspace", which Rust answers).
  const openWorkspace = useCallback(async (target: WorkspaceSection, browser = false, from: 'sidebar' | 'page' = 'sidebar') => {
    setLinkError(null);
    try {
      await call('open_workspace', { section: target, browser });
    } catch (error) {
      setLinkError({ message: toCommandError(error).message, from });
    }
  }, []);

  const { pause, resume } = pauseActions;
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      const action = matchShortcut(event, {
        typing: isTypingTarget(event.target),
        modalOpen: document.querySelector('dialog[open]') !== null,
        menuOpen: document.querySelector('[role="menu"]') !== null,
      });
      if (!action) return;
      event.preventDefault();
      if (action.type === 'navigate') navigate(action.route);
      else if (action.type === 'openWorkspace') void openWorkspace(action.section);
      else if (action.type === 'search') setSearchOpen(true);
      else if (action.type === 'toggleSidebar') toggleSidebar();
      else if (action.type === 'showShortcuts') setShortcutsOpen(true);
      else {
        const state = trackerStatusStore.getSnapshot().data?.state;
        if (!state) return;
        const mode = pauseAction(state);
        if (mode === 'resume') void resume();
        else if (mode === 'pause') void pause(null);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigate, openWorkspace, pause, resume, toggleSidebar]);

  const settingsTab = settingsTabOf(route);

  return (
    <div className="app-shell" data-sidebar={sidebar.collapsed ? 'collapsed' : 'expanded'}>
      <Sidebar
        controls={sidebar}
        route={route}
        onNavigate={navigate}
        onOpenWorkspace={openWorkspace}
        searchOpen={searchOpen}
        onSearch={setSearchOpen}
        linkError={linkErrorAt('sidebar')}
        onShowShortcuts={() => setShortcutsOpen(true)}
        shortcutError={pauseActions.error?.message ?? null}
      />
      <main className="app-main" ref={mainRef} tabIndex={-1}>
        <ErrorBoundary key={section} label="This page">
          {section === 'home' ? <HomeView onNavigate={navigate} /> : null}
          {section === 'time' ? <TimeView /> : null}
          {section === 'settings' && settingsTab ? (
            <SettingsView
              tab={settingsTab}
              onNavigate={navigate}
              onOpenWorkspace={(target, browser) => void openWorkspace(target, browser, 'page')}
              linkError={linkErrorAt('page')}
            />
          ) : null}
        </ErrorBoundary>
      </main>
      {shortcutsOpen ? <ShortcutsDialog onClose={() => setShortcutsOpen(false)} /> : null}
    </div>
  );
}
