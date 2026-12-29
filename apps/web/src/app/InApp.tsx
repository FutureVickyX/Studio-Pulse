/** Inside the desktop app: what stands in for this web app's sidebar, settings and automation. */

import '@studio-pulse/ui/sidebar.css';
import { BellButton, EmptyState, IconChevronDown, IconExternal, Menu } from '@studio-pulse/ui';

import { ROLE_LABEL } from '../lib/model';
import { linkToWorkspace, type Route } from '../lib/router';
import { useWorkspace } from './workspace';
import { useWorkspaceTools, type ReportLinks } from './WorkspaceTools';

/** This page on the website, in the same workspace. The app opens links like it in the person's browser. */
const website = (...page: Parameters<typeof linkToWorkspace>) => `${window.location.origin}${window.location.pathname}${linkToWorkspace(...page)}`;

export function WorkspaceBar({ unread, ...links }: ReportLinks & { unread: number | undefined }) {
  const { workspace, workspaces, selectWorkspace, nav } = useWorkspace();
  const tools = useWorkspaceTools(links);
  return (
    <>
      <header className="web-bar">
        <div className="web-bar__name">
          {workspaces.length > 1 ? (
            // Only what is shown here: where this device's time goes is chosen in the app's settings.
            <Menu aria-label="Workspaces" placement="bottom-start"
              items={workspaces.map((w) => ({
                id: w.id, label: w.name, hint: ROLE_LABEL[w.role], checked: w.id === workspace.id, onSelect: () => selectWorkspace(w.id),
              }))}
              trigger={(props) => (
                <button type="button" className="web-bar__switch" {...props} aria-label={`Workspace: ${workspace.name}`} title="Switch workspace">
                  <span>{workspace.name}</span><IconChevronDown size={14} />
                </button>
              )}
            />
          ) : <span>{workspace.name}</span>}
        </div>
        {tools.buttons}
        <BellButton count={unread} onClick={() => nav.showNotifications(true)} />
        <a className="web-side-square" href={website(nav.location, workspace.id)} target="_blank" rel="noopener noreferrer"
          aria-label="Open on the website" title="Open on the website">
          <IconExternal size={16} />
        </a>
      </header>
      {tools.dialogs}
    </>
  );
}

/** In place of a page the app leaves to the website. */
export function OnTheWebsite({ route }: { route: Extract<Route, { name: 'settings' | 'automation' }> }) {
  const { workspace } = useWorkspace();
  const settings = route.name === 'settings';
  return (
    <div className="web-page">
      <EmptyState
        title={settings ? 'Workspace settings are on the website' : 'Automation is on the website'}
        action={
          <a className="sp-btn sp-btn--primary" href={website({ route, taskId: null }, workspace.id)} target="_blank" rel="noopener noreferrer">
            Open the website
          </a>
        }
      >
        {settings
          ? 'Your team, integrations, export and security open in your browser. You may need to sign in there once.'
          : 'Reminders, digests and workspace rules open in your browser. You may need to sign in there once.'}
      </EmptyState>
    </div>
  );
}
