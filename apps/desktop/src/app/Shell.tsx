import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Route, WorkspaceSection } from '@studio-pulse/shared-types';
import type { ForwardedKey } from '@studio-pulse/shared-types/embed';
import { isTypingTarget, useAppearance, useSidebar } from '@studio-pulse/ui';
import { ErrorBoundary } from '../components/common';
import { useAccount } from '../hooks/useCloud';
import { useAppInfo, useSettings, useTrackerActions } from '../hooks/useLive';
import { ShortcutsDialog } from './ShortcutsDialog';
import { Sidebar } from './Sidebar';
import { hasAccount } from '../lib/account';
import { openSignIn, subscribe } from '../lib/api';
import { matchShortcut } from '../lib/keyboard';
import type { ShortcutAction } from '../lib/keyboard';
import { isRoute, resolveNavigation, sectionOf, settingsTabOf, visibleRoute } from '../lib/routes';
import { pauseAction } from '../lib/status';
import { trackerStatusStore } from '../lib/stores';
import { APPEARANCE_KEY, SIDEBAR_KEY } from '../lib/preferences';
import { openTeam } from '../lib/workspaceFrame';
import type { TeamView } from '../lib/workspaceFrame';
import { HomeView } from '../views/HomeView';
import { SettingsView } from '../views/settings/SettingsView';
import { TimeView } from '../views/TimeView';
import { WorkspacePane } from '../views/WorkspacePane';

export function Shell() {
  const [requestedRoute, setRoute] = useState<Route>('home');
  const { data: accountStatus } = useAccount();
  const accountState = accountStatus?.state;
  const account = hasAccount(accountState);
  const userId = account ? accountStatus?.userId ?? null : null;
  const route = visibleRoute(requestedRoute, accountState);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const pauseActions = useTrackerActions();
  const sidebar = useSidebar(SIDEBAR_KEY);
  const { toggle: toggleSidebar } = sidebar;

  // The team workspace: loaded when first opened, then kept while the app's own pages are shown.
  const workspaceUrl = useAppInfo().data?.workspaceUrl ?? null;
  const [savedTeam, setTeam] = useState<TeamView | null>(null);
  const team = workspaceUrl !== null && savedTeam?.userId === userId ? savedTeam : null;
  const teamShown = team?.shown === true;
  const teamAvailable = account && workspaceUrl !== null;
  // Logging out forgets it: signing in again stays on the page where that was done.
  useEffect(() => setTeam((current) => (current?.userId === userId ? current : null)), [userId]);
  const [appearance] = useAppearance(APPEARANCE_KEY);
  const theme = useSettings().data?.general.theme;
  const look = useMemo(() => ({ ...appearance, theme: theme ?? appearance.theme }), [appearance, theme]);

  const navigate = useCallback((requested: Route) => {
    setTeam((current) => current && { ...current, shown: false });
    setRoute((current) => resolveNavigation(current, requested));
  }, []);

  // In a window of its own. If that fails, the page's button tries again and says what is wrong.
  const signIn = useCallback(() => { void openSignIn().catch(() => navigate('settings/profile')); }, [navigate]);

  // A new section starts at the top of the page.
  const section = sectionOf(route);
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [section, teamShown]);

  // Rust → UI navigation (tray menu, "Open Studio Pulse" from the indicator).
  useEffect(
    () =>
      subscribe('app://navigate', (payload) => {
        if (isRoute(payload)) navigate(payload);
      }),
    [navigate],
  );

  // One path for the sidebar, the page search and Ctrl+2/3/4.
  const openWorkspace = useCallback((target: WorkspaceSection) => {
    if (userId !== null) setTeam((current) => openTeam(current, userId, target));
  }, [userId]);

  const { pause, resume } = pauseActions;
  const run = useCallback((action: ShortcutAction) => {
    if (action.type === 'navigate') navigate(action.route);
    else if (action.type === 'openWorkspace') openWorkspace(action.section);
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
  }, [navigate, openWorkspace, pause, resume, toggleSidebar]);

  const shortcutFor = useCallback((key: ForwardedKey & { altKey: boolean; metaKey: boolean; repeat?: boolean }, typing: boolean) =>
    matchShortcut(key, {
      typing,
      modalOpen: document.querySelector('dialog[open]') !== null,
      menuOpen: document.querySelector('[role="menu"]') !== null,
      team: teamAvailable,
    }), [teamAvailable]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      const action = shortcutFor(event, isTypingTarget(event.target));
      if (!action) return;
      event.preventDefault();
      run(action);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [run, shortcutFor]);

  // Pressed in the workspace, which has its own search and says when someone is typing by not asking.
  const onWorkspaceKey = (key: ForwardedKey) => {
    const action = shortcutFor({ ...key, altKey: false, metaKey: false }, false);
    if (action && action.type !== 'search') run(action);
  };

  const settingsTab = settingsTabOf(route);
  // The stored choice, not the membership it names: that list arrives later, or not at all offline.
  const chosenWorkspace = accountStatus?.syncWorkspaceId ?? null;

  return (
    <div className="app-shell" data-sidebar={sidebar.collapsed ? 'collapsed' : 'expanded'}>
      <Sidebar
        controls={sidebar}
        route={route}
        onNavigate={navigate}
        onSignIn={signIn}
        workspacePage={teamShown ? team.page : null}
        workspaceShown={teamShown}
        onOpenWorkspace={openWorkspace}
        searchOpen={searchOpen}
        onSearch={setSearchOpen}
        onShowShortcuts={() => setShortcutsOpen(true)}
        shortcutError={pauseActions.error?.message ?? null}
      />
      <main className="app-main" ref={mainRef} tabIndex={-1} hidden={teamShown}>
        {teamShown ? null : (
          <ErrorBoundary key={section} label="This page">
            {section === 'home' ? <HomeView onNavigate={navigate} onSignIn={signIn} /> : null}
            {section === 'time' ? <TimeView /> : null}
            {section === 'settings' && settingsTab ? <SettingsView tab={settingsTab} onNavigate={navigate} /> : null}
          </ErrorBoundary>
        )}
      </main>
      {team && workspaceUrl ? (
        <WorkspacePane
          key={`${team.userId}:${chosenWorkspace ?? ''}`}
          base={workspaceUrl}
          view={team}
          workspaceId={chosenWorkspace}
          appearance={look}
          onPage={(page) => setTeam((current) => current && { ...current, page })}
          onKey={onWorkspaceKey}
          signedIn={accountState === 'signedIn'}
          onSignIn={signIn}
          onProfile={() => navigate('settings/profile')}
        />
      ) : null}
      {shortcutsOpen ? <ShortcutsDialog team={teamAvailable} onClose={() => setShortcutsOpen(false)} /> : null}
    </div>
  );
}
