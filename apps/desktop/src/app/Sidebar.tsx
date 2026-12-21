import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { Route, WorkspaceSection } from '@studio-pulse/shared-types';
import { currentTimeZone, formatDayLabel, groupActivityByHour } from '@studio-pulse/time-engine';
import {
  ActivityGrid, BrandMark, Dialog, IconApps, IconBell, IconChart, IconClock, IconExternal,
  IconHome, IconKeyboard, IconNotes, IconProjects, IconSearch, IconSettings, IconTasks, IconTeam,
} from '@studio-pulse/ui';
import { LiveDuration, StatusLabel } from '../components/common';
import { PauseControl } from '../components/PauseControl';
import { useAccount, useSyncStatus } from '../hooks/useCloud';
import { useReport } from '../hooks/useEvents';
import { useAppInfo, useNow, useTrackerStatus } from '../hooks/useLive';
import { clockTime, count, duration, UI_LOCALE } from '../lib/format';
import { NAV_ITEMS, SETTINGS_TABS, sectionOf, settingsRoute } from '../lib/routes';
import { describeStatus, hasLiveSession } from '../lib/status';
import { sidebarSyncLabel } from '../lib/sync';

const icons = {
  home: IconHome, overview: IconApps, projects: IconProjects, tasks: IconTasks, notes: IconNotes,
  time: IconClock, analytics: IconChart, notifications: IconBell, automation: IconSettings,
  team: IconTeam, settings: IconSettings,
};

const workspacePages: readonly [WorkspaceSection, string][] = [
  ['overview', 'Overview'], ['projects', 'Projects'], ['tasks', 'Tasks'], ['notes', 'Notes'],
  ['time', 'Time'], ['analytics', 'Analytics'], ['notifications', 'Notifications'], ['automation', 'Automation'],
];

interface SidebarProps {
  route: Route;
  onNavigate: (route: Route) => void;
  onOpenWorkspace: (section: WorkspaceSection, browser?: boolean) => void;
  searchOpen: boolean;
  onSearch: (open: boolean) => void;
  linkError: string | null;
  onShowShortcuts: () => void;
  shortcutError: string | null;
}

interface Destination {
  name: string;
  icon: ReactNode;
  group: string;
  open: () => void;
  current?: boolean;
  digit?: number;
}

export function Sidebar({
  route, onNavigate, onOpenWorkspace, searchOpen, onSearch, linkError, onShowShortcuts, shortcutError,
}: SidebarProps) {
  const section = sectionOf(route);
  const info = useAppInfo().data;
  const account = useAccount().data;
  const workspace = account?.workspaces.find((w) => w.id === account.syncWorkspaceId);
  const profile = account?.displayName || account?.email || 'This device';
  const local: Destination[] = NAV_ITEMS.filter((item) => item.available).map((item) => {
    const Icon = icons[item.section];
    return {
      name: item.section === 'time' ? 'Local time' : item.label, icon: <Icon size={18} />, group: 'Desktop',
      current: section === item.section, digit: item.digit, open: () => onNavigate(item.section),
    };
  });
  const team: Destination[] = info?.workspaceUrl ? workspacePages.map(([target, name]) => {
    const Icon = icons[target];
    const hint = NAV_ITEMS.find((item) => item.workspace === target);
    return {
      name, icon: <Icon size={18} />, group: 'Workspace', open: () => onOpenWorkspace(target),
      ...(hint ? { digit: hint.digit } : {}),
    };
  }) : [];
  const pages = [...local, ...team, ...SETTINGS_TABS.map(({ label, tab }) => ({
    name: label, group: 'Settings', icon: <IconSettings size={17} />, open: () => onNavigate(settingsRoute(tab)),
  }))];

  function row(item: Destination) {
    return (
      <button type="button" key={item.name} className="web-nav__item"
        aria-current={item.current ? 'page' : undefined} onClick={item.open}
        title={item.group === 'Workspace' ? `Open ${item.name} in the workspace window` : item.name}>
        {item.icon}{item.name}
        {item.digit && <span className="web-nav__count" aria-hidden="true">Ctrl {item.digit}</span>}
      </button>
    );
  }

  return (
    <aside className="web-sidebar app-sidebar" aria-label="Studio Pulse">
      <div className="web-sidebar__scroll">
        <div className="web-brand">
          <BrandMark size={29} />
          <div className="web-brand__text">
            <span className="web-brand__name">Studio Pulse</span>
            <span className="web-brand__workspace">Desktop{info && ` · v${info.version}`}</span>
          </div>
          <button type="button" className="web-side-square" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)" onClick={onShowShortcuts}>
            <IconKeyboard size={17} />
          </button>
        </div>
        <button className="web-find" type="button" aria-keyshortcuts="Control+k" onClick={() => onSearch(true)}>
          <IconSearch size={16} />Find a page<kbd aria-hidden="true">Ctrl K</kbd>
        </button>
        <LocalActivity onOpen={() => onNavigate('time')} />
        <nav className="web-nav" aria-label="Desktop">{local.map(row)}</nav>
        {team.length > 0 && (
          <section className="web-shortcuts">
            <h2>Team workspace
              <button type="button" onClick={() => onOpenWorkspace('overview', true)}
                aria-label="Open in browser" title="Open in browser"><IconExternal size={15} /></button>
            </h2>
            <nav className="web-nav" aria-label="Team workspace">{team.map(row)}</nav>
          </section>
        )}
        {linkError && <p className="app-inline-error" role="alert">{linkError}</p>}
      </div>
      <div className="web-sidebar__footer">
        <TrackerFooter />
        {shortcutError && <p className="app-inline-error" role="alert">{shortcutError}</p>}
        <div className="web-me">
          <span className="app-avatar" aria-hidden="true">{account?.userId ? profile.slice(0, 1).toLocaleUpperCase() : <IconHome size={16} />}</span>
          <div className="web-me__text">
            <span className="web-me__name" title={workspace?.name}>{profile}</span>
            <SyncFooterStatus onNavigate={onNavigate} />
          </div>
          <button type="button" className="web-side-square" aria-label="Workspace settings" title="Workspace settings"
            onClick={() => onNavigate('settings/workspace')}><IconSettings size={17} /></button>
        </div>
      </div>
      {searchOpen && <PageSearch pages={pages} close={() => onSearch(false)} />}
    </aside>
  );
}

function LocalActivity({ onOpen }: { onOpen: () => void }) {
  const report = useReport('last7');
  const { summary, timeZone } = report;
  const rows = useMemo(() => summary
    ? groupActivityByHour(summary.timeline.filter((item) => item.kind === 'active'), summary.range)
    : undefined, [summary]);
  return (
    <ActivityGrid label="Active time on this device" empty="No activity yet" rows={rows}
      days={summary?.range.days ?? []} timeZone={timeZone} formatDuration={duration}
      formatDay={(day) => formatDayLabel(day, timeZone, report.anchorMs, UI_LOCALE)}
      openTime={onOpen} message={report.error
        ? <button type="button" className="web-activity__message" onClick={report.reload}>Activity unavailable · Retry</button>
        : null} />
  );
}

function TrackerFooter() {
  const { data: status, error, reload } = useTrackerStatus();
  if (!status) return error ? <button type="button" onClick={() => void reload()}>Retry tracker status</button> : null;
  const presentation = describeStatus(status, { formatTime: (ms) => clockTime(ms, currentTimeZone()) });
  const live = hasLiveSession(status) ? status.current : null;
  return (
    <div className="app-tracker" aria-label="Tracking status" role="group">
      <div className="app-tracker__state" title={presentation.headline}>
        <StatusLabel presentation={presentation} />
        {live && <span className="sp-truncate">{live.applicationName} · <LiveDuration startedAt={live.startedAt} /></span>}
      </div>
      <PauseControl state={status.state} size="sm" placement="top-start" />
    </div>
  );
}

function PageSearch({ pages, close }: { pages: Destination[]; close: () => void }) {
  const [query, setQuery] = useState('');
  const matches = pages.filter((p) => (p.name + ' ' + p.group).toLowerCase().includes(query.trim().toLowerCase()));
  const pick = (page: Destination) => { close(); page.open(); };
  return (
    <Dialog open title="Find a page" onClose={close}>
      <label className="web-search-box">
        <IconSearch size={18} />
        <input type="search" autoFocus aria-label="Find a page" placeholder="Search pages and settings" value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches[0]) {
              e.preventDefault();
              pick(matches[0]);
            }
          }} />
      </label>
      <div className="web-search-results">
        {matches.map((page) => (
          <button type="button" key={page.group + page.name} onClick={() => pick(page)}>
            {page.icon}<span>{page.name}</span><small>{page.group}</small>
          </button>
        ))}
        {!matches.length && <p role="status">No matching pages</p>}
      </div>
    </Dialog>
  );
}

/**
 * Subtle one-line sync state in the sidebar footer ("Local only", "Synced 2 min ago", "3 waiting
 * to sync", "Sync paused — sign in"). Opens Settings › Sync. Shows nothing while the state is
 * unknown rather than guessing.
 */
function SyncFooterStatus({ onNavigate }: { onNavigate: (route: Route) => void }) {
  const account = useAccount();
  const sync = useSyncStatus();
  const now = useNow(30_000);
  const label = sidebarSyncLabel({ account: account.data?.state, overview: sync.data, nowMs: now, formatCount: count });
  if (!label) {
    const failure = account.error ?? (account.data?.state === 'signedIn' ? sync.error : null);
    return failure ? (
      <span className="app-sidebar__sync" title={failure.message}>
        Sync status unavailable
      </span>
    ) : null;
  }
  return (
    <button
      type="button"
      className="app-sidebar__sync"
      data-emphasis={label.emphasis}
      title={label.title}
      onClick={() => onNavigate('settings/sync')}
    >
      {label.text}
      <span className="sp-visually-hidden">. {label.title}</span>
    </button>
  );
}
