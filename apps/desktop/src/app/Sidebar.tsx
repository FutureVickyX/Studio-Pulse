import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Route, WorkspaceSection } from '@studio-pulse/shared-types';
import { currentTimeZone, formatDayLabel, groupActivityByHour } from '@studio-pulse/time-engine';
import {
  ActivityGrid, BrandMark, Dialog, IconApps, IconBell, IconChart, IconCheckCircle, IconClock, IconCloud,
  IconExternal, IconHome, IconInfo, IconKeyboard, IconMonitor, IconNotes, IconProjects,
  IconPulse, IconSettings, IconTasks, IconTeam, Menu, SearchInput,
} from '@studio-pulse/ui';
import type { MenuItem } from '@studio-pulse/ui';
import { LiveDuration, StatusLabel } from '../components/common';
import { PauseControl } from '../components/PauseControl';
import { useAccount, useSyncStatus } from '../hooks/useCloud';
import { useReport } from '../hooks/useEvents';
import { useAppInfo, useNow, useTrackerStatus } from '../hooks/useLive';
import { selectedWorkspace } from '../lib/account';
import { clockTime, count, duration, UI_LOCALE } from '../lib/format';
import { NAV_ITEMS, SETTINGS_TABS, settingsRoute, sidebarSection } from '../lib/routes';
import { describeStatus, hasLiveSession } from '../lib/status';
import { sidebarSyncLabel } from '../lib/sync';

const icons = {
  home: IconHome, overview: IconApps, projects: IconProjects, tasks: IconTasks, notes: IconNotes,
  time: IconClock, analytics: IconChart, notifications: IconBell, automation: IconSettings,
  team: IconTeam, settings: IconSettings,
};

const workspacePages: readonly [WorkspaceSection, string][] = [
  ['overview', 'Overview'], ['projects', 'Projects'], ['tasks', 'Tasks'], ['notes', 'Notes'],
  ['time', 'Time'], ['analytics', 'Analytics'], ['notifications', 'Notifications'],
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
  disabled?: boolean;
}

export function Sidebar({
  route, onNavigate, onOpenWorkspace, searchOpen, onSearch, linkError, onShowShortcuts, shortcutError,
}: SidebarProps) {
  const current = sidebarSection(route);
  const info = useAppInfo();
  const linked = Boolean(info.data?.workspaceUrl);
  const local: Destination[] = NAV_ITEMS.filter((item) => item.available && item.section !== 'settings').map((item) => {
    const Icon = item.section === 'time' ? IconPulse : icons[item.section];
    return {
      name: item.label, icon: <Icon size={18} />, group: 'This device',
      current: current === item.section, open: () => onNavigate(item.section),
    };
  });
  const team: Destination[] = workspacePages.map(([target, name]) => {
    const Icon = icons[target];
    return {
      name, icon: <Icon size={18} />, group: 'Team workspace', disabled: !linked,
      open: () => onOpenWorkspace(target),
    };
  });
  const pages = [
    ...local,
    { name: 'Settings', group: 'This device', icon: <IconSettings size={17} />, open: () => onNavigate('settings') },
    ...(linked ? [...team, {
      name: 'Automation', group: 'Team workspace', icon: <IconSettings size={17} />,
      open: () => onOpenWorkspace('automation'),
    }] : []),
    ...SETTINGS_TABS.map(({ label, tab }) => ({
      name: label, group: 'Settings', icon: <IconSettings size={17} />, open: () => onNavigate(settingsRoute(tab)),
    })),
  ];

  function row(item: Destination) {
    return (
      <button type="button" key={item.name} className="web-nav__item" disabled={item.disabled}
        aria-current={item.current ? 'page' : undefined} onClick={item.open}
        title={item.group === 'Team workspace' && linked ? `Open ${item.name} in the workspace window` : undefined}>
        {item.icon}{item.name}
      </button>
    );
  }

  return (
    <>
      <aside className="web-sidebar app-sidebar" aria-label="Studio Pulse">
        <header className="web-brand">
          <BrandMark size={24} />
          <span className="web-brand__name">Studio Pulse</span>
        </header>
        <div className="web-sidebar__scroll">
          <LocalActivity onOpen={() => onNavigate('time')} />
          <nav className="web-nav" aria-label="Primary">
            {local.map(row)}
          </nav>
          <section className="app-workspace">
            <h2>Team workspace</h2>
            {!linked && (info.error ? (
              <button type="button" className="app-link" onClick={() => void info.reload()}>Retry workspace link</button>
            ) : info.data ? <p className="sp-muted">Workspace links are unavailable in this build.</p> : null)}
            <nav className="web-nav" aria-label="Team workspace">{team.map(row)}</nav>
            {linkError && <p className="app-inline-error" role="alert">{linkError}</p>}
          </section>
        </div>
        <footer className="web-sidebar__footer">
          <TrackerFooter />
          {shortcutError && <p className="app-inline-error" role="alert">{shortcutError}</p>}
          <Profile
            onNavigate={onNavigate}
            onOpenWorkspace={onOpenWorkspace}
            onShowShortcuts={onShowShortcuts}
            linked={linked}
            settingsActive={current === 'settings'}
          />
        </footer>
      </aside>
      {searchOpen && <PageSearch pages={pages} close={() => onSearch(false)} />}
    </>
  );
}

function Profile({ onNavigate, onOpenWorkspace, onShowShortcuts, linked, settingsActive }:
  Pick<SidebarProps, 'onNavigate' | 'onOpenWorkspace' | 'onShowShortcuts'> & { linked: boolean; settingsActive: boolean }) {
  const account = useAccount();
  const sync = useSyncStatus();
  const now = useNow(30_000);
  const user = account.data;
  const workspace = user && selectedWorkspace(user);
  const name = user?.displayName?.trim() || user?.email || 'This device';
  const initials = name.split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]).join('').toLocaleUpperCase();
  const label = sidebarSyncLabel({ account: user?.state, overview: sync.data, nowMs: now, formatCount: count });
  const failure = account.error ?? (user?.state === 'signedIn' ? sync.error : null);
  const status = failure ? 'Sync status unavailable' : label?.text ?? 'Checking sync…';
  const upToDate = !failure && user?.state === 'signedIn' && sync.data?.phase === 'idle'
    && sync.data.pendingCount === 0 && sync.data.rejectedCount === 0 && sync.data.workspaceId === workspace?.id;
  const items: MenuItem[] = [
    {
      id: 'account', label: user?.state === 'signedOut' || user?.state === 'sessionExpired' ? 'Sign in' : 'Account and sync',
      icon: <IconCloud />, onSelect: () => onNavigate('settings/sync'),
    },
    { id: 'team', label: 'Manage workspace', icon: <IconTeam />, onSelect: () => onNavigate('team') },
    ...(linked ? [
      { id: 'automation', label: 'Automation', icon: <IconSettings />, onSelect: () => onOpenWorkspace('automation') },
      { id: 'browser', label: 'Open workspace in browser', icon: <IconExternal />, onSelect: () => onOpenWorkspace('overview', true) },
    ] : []),
    { id: 'shortcuts', label: 'Keyboard shortcuts', icon: <IconKeyboard />, onSelect: onShowShortcuts },
    { id: 'about', label: 'About Studio Pulse', icon: <IconInfo />, onSelect: () => onNavigate('settings/about') },
  ];

  return (
    <div className="web-me">
      <Menu
        aria-label="Account controls"
        placement="top-start"
        items={items}
        trigger={(props) => (
          <button {...props} type="button" className="app-profile"
            aria-label={`Account controls for ${name}. ${workspace?.name ?? 'This device'}. ${status}`}
            title={[name, workspace?.name, status, failure?.message ?? label?.title].filter(Boolean).join(' · ')}>
            <span className="app-avatar" aria-hidden="true">{user?.userId ? initials : <IconMonitor size={17} />}</span>
            <span className="web-me__text">
              <span className="web-me__name">{name}</span>
              <span className="app-sidebar__sync" data-emphasis={label?.emphasis}>
                {workspace && upToDate
                  ? <><IconCheckCircle size={13} /><span>{workspace.name}</span></>
                  : <span>{status}</span>}
              </span>
            </span>
          </button>
        )}
      />
      <button type="button" className="app-profile__settings" aria-label="Settings" title="Settings"
        aria-current={settingsActive ? 'page' : undefined} onClick={() => onNavigate('settings')}>
        <IconSettings size={18} />
      </button>
    </div>
  );
}

function LocalActivity({ onOpen }: { onOpen: () => void }) {
  const report = useReport('last7');
  const { summary, timeZone } = report;
  const rows = useMemo(() => summary
    ? groupActivityByHour(summary.timeline.filter((item) => item.kind === 'active'), summary.range)
    : undefined, [summary]);
  return (
    <ActivityGrid label="Active time on this device" destination="Activities" empty="No activity yet" rows={rows}
      days={summary?.range.days ?? []} timeZone={timeZone} formatDuration={duration}
      formatDay={(day) => formatDayLabel(day, timeZone, report.anchorMs, UI_LOCALE)}
      openTime={onOpen} message={report.error
        ? <button type="button" className="web-activity__message" onClick={report.reload}>Activity unavailable · Retry</button>
        : null} />
  );
}

function TrackerFooter() {
  const { data: status, error, reload } = useTrackerStatus();
  if (!status) return error
    ? <button type="button" className="app-link" onClick={() => void reload()}>Retry tracker status</button>
    : <div className="app-tracker sp-muted" role="status">Checking tracker…</div>;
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
  const input = useRef<HTMLInputElement>(null);
  // Dialog calls showModal after mounting, which moves focus to its close button.
  useEffect(() => { input.current?.focus(); }, []);
  const matches = pages.filter((p) => (p.name + ' ' + p.group).toLowerCase().includes(query.trim().toLowerCase()));
  const pick = (page: Destination) => { close(); page.open(); };
  return (
    <Dialog open title="Find a page" onClose={close}>
      <SearchInput
        inputRef={input}
        aria-label="Find a page"
        placeholder="Search pages and settings"
        value={query}
        onValueChange={setQuery}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches[0]) {
            e.preventDefault();
            pick(matches[0]);
          }
        }}
      />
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
