import { useCallback, useEffect, useRef, useState } from 'react';
import type { Route, WorkspaceSection } from '@studio-pulse/shared-types';
import { Button, Dialog, Kbd } from '@studio-pulse/ui';
import { ErrorBoundary } from '../components/common';
import { useTrackerActions } from '../hooks/useLive';
import { Sidebar } from './Sidebar';
import { call, subscribe } from '../lib/api';
import { toCommandError } from '../lib/errors';
import { matchShortcut, SHORTCUTS, workspaceShortcutNote } from '../lib/keyboard';
import { isRoute, resolveNavigation, sectionOf, settingsTabOf } from '../lib/routes';
import { pauseAction } from '../lib/status';
import { trackerStatusStore } from '../lib/stores';
import { HomeView } from '../views/HomeView';
import { SettingsView } from '../views/settings/SettingsView';
import { TimeView } from '../views/TimeView';

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color'].includes(target.type);
  }
  return false;
}

export function Shell() {
  const [route, setRoute] = useState<Route>('home');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const pauseActions = useTrackerActions();

  const navigate = useCallback((requested: Route) => {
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

  // One path for the sidebar entries and Ctrl+2/3/4, so both report a failure the same way
  // (including "this build doesn't link to a team workspace", which Rust answers).
  const [linkError, setLinkError] = useState<string | null>(null);
  const openWorkspace = useCallback(async (target: WorkspaceSection, browser = false) => {
    setLinkError(null);
    try {
      await call('open_workspace', { section: target, browser });
    } catch (error) {
      setLinkError(toCommandError(error).message);
    }
  }, []);

  const { pause, resume } = pauseActions;
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      const action = matchShortcut(event, {
        typing: isTypingTarget(event.target),
        modalOpen: document.querySelector('dialog[open]') !== null,
      });
      if (!action) return;
      event.preventDefault();
      if (action.type === 'navigate') navigate(action.route);
      else if (action.type === 'openWorkspace') void openWorkspace(action.section);
      else if (action.type === 'search') setSearchOpen(true);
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
  }, [navigate, openWorkspace, pause, resume]);

  const settingsTab = settingsTabOf(route);

  return (
    <div className="app-shell">
      <Sidebar
        route={route}
        onNavigate={navigate}
        onOpenWorkspace={openWorkspace}
        searchOpen={searchOpen}
        onSearch={setSearchOpen}
        linkError={linkError}
        onShowShortcuts={() => setShortcutsOpen(true)}
        shortcutError={pauseActions.error?.message ?? null}
      />
      <main className="app-main" ref={mainRef} tabIndex={-1}>
        <ErrorBoundary key={section} label="This page">
          {section === 'home' ? <HomeView onNavigate={navigate} /> : null}
          {section === 'time' ? <TimeView /> : null}
          {section === 'settings' && settingsTab ? <SettingsView tab={settingsTab} onNavigate={navigate} /> : null}
        </ErrorBoundary>
      </main>
      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Shortcuts sheet
// ---------------------------------------------------------------------------------------------

const workspaceNote = workspaceShortcutNote();

function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Keyboard shortcuts"
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <dl className="app-shortcuts">
        {SHORTCUTS.map((shortcut) => (
          <div key={shortcut.keys.join('+') + shortcut.description} className="app-shortcuts__row">
            <dt>{shortcut.description}</dt>
            <dd>
              {shortcut.keys.map((key, index) => (
                <span key={key}>
                  {index > 0 ? <span className="app-shortcuts__plus">+</span> : null}
                  <Kbd>{key}</Kbd>
                </span>
              ))}
            </dd>
          </div>
        ))}
      </dl>
      {workspaceNote ? <p className="app-dialog-text sp-faint">{workspaceNote}</p> : null}
    </Dialog>
  );
}
