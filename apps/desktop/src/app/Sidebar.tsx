import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { AccountStatus, Route, WorkspaceSection } from '@studio-pulse/shared-types';
import { currentTimeZone, formatDayLabel, formatDuration, groupActivityByHour } from '@studio-pulse/time-engine';
import {
  ActivityGrid, Dialog, IconApps, IconBell, IconChart, IconCheckCircle, IconClock, IconExternal, IconHome,
  IconKeyboard, IconLock, IconMonitor, IconNotes, IconProjects, IconPulse, IconSettings, IconSignOut, IconTasks, IconTeam,
  IconUser, SearchInput, Separator, SidebarAlert, SidebarFrame, SidebarNav, SidebarProfile, SidebarRetry, SidebarTip, StatusDot,
} from '@studio-pulse/ui';
import type { MenuItem, NavItem, SidebarControls } from '@studio-pulse/ui';
import { LiveDuration, StatusLabel } from '../components/common';
import { PauseControl } from '../components/PauseControl';
import { useAccount, useSyncStatus } from '../hooks/useCloud';
import { useReport } from '../hooks/useEvents';
import { useAppInfo, useNow, useTrackerStatus } from '../hooks/useLive';
import { selectedWorkspace } from '../lib/account';
import { clockTime, count, duration, UI_LOCALE } from '../lib/format';
import { NAV_ITEMS, SETTINGS_TABS, settingsRoute, settingsTabOf, sidebarSection } from '../lib/routes';
import { describeStatus, hasLiveSession, lastSessionMs } from '../lib/status';
import { sidebarSyncLabel } from '../lib/sync';
import { SignOutDialog } from '../views/settings/accountForms';

const icons = {
  home: IconHome, tasks: IconTasks, notes: IconNotes, projects: IconProjects,
  time: IconPulse, team: IconTeam, settings: IconSettings,
};

/** For the page search. Notifications is listed in the profile menu instead of the navigation. */
const workspacePages: readonly [WorkspaceSection, string, typeof IconApps][] = [
  ['overview', 'Overview', IconApps], ['projects', 'Projects', IconProjects], ['tasks', 'Tasks', IconTasks],
  ['notes', 'Notes', IconNotes], ['time', 'Time', IconClock], ['analytics', 'Analytics', IconChart],
  ['notifications', 'Notifications', IconBell],
];

interface SidebarProps {
  controls: SidebarControls;
  route: Route;
  onNavigate: (route: Route) => void;
  onOpenWorkspace: (section: WorkspaceSection, browser?: boolean) => void;
  searchOpen: boolean;
  onSearch: (open: boolean) => void;
  linkError: string | null;
  onShowShortcuts: () => void;
  shortcutError: string | null;
}

/** Under Settings and in the page search. The workspace tab is the Team page, listed on its own. */
const settingsPages = SETTINGS_TABS.filter(({ tab }) => tab !== 'workspace');

/** A page search result. */
interface Destination {
  name: string;
  icon: ReactNode;
  group: string;
  open: () => void;
}

export function Sidebar({
  controls, route, onNavigate, onOpenWorkspace, searchOpen, onSearch, linkError, onShowShortcuts, shortcutError,
}: SidebarProps) {
  const [loggingOut, setLoggingOut] = useState(false);
  const { collapsed } = controls;
  const info = useAppInfo();
  const linked = Boolean(info.data?.workspaceUrl);
  const section = sidebarSection(route);

  const local = NAV_ITEMS.filter((item) => item.available).map((item): NavItem => {
    const Icon = icons[item.section];
    return {
      id: item.section, label: item.label, icon: <Icon size={18} />,
      current: section === item.section, onSelect: () => onNavigate(item.section),
      ...(item.section === 'settings' && {
        itemsLabel: 'Settings pages',
        items: settingsPages.map(({ tab, label }) => ({
          id: settingsRoute(tab), label, current: section === 'settings' && settingsTabOf(route) === tab,
          onSelect: () => onNavigate(settingsRoute(tab)),
        })),
      }),
    };
  });
  const team = workspacePages.map(([target, label, Icon]): NavItem => ({
    id: target, label, icon: <Icon size={18} />, disabled: !linked,
    title: linked ? `Open ${label} in the workspace window` : info.data ? `${label} isn’t available in this build` : label,
    onSelect: () => onOpenWorkspace(target),
  }));

  const results = (group: string, items: readonly NavItem[]) => items.map((item): Destination => ({
    name: item.label, icon: item.icon, group, open: item.onSelect,
  }));
  const pages: Destination[] = [
    ...results('This device', local),
    // The rest are links on the Team page and in Settings › Profile; the sidebar leaves them out.
    ...(linked ? [
      ...results('Team workspace', team),
      { name: 'Automation', group: 'Team workspace', icon: <IconSettings size={18} />, open: () => onOpenWorkspace('automation') },
      { name: 'Workspace settings', group: 'Team workspace', icon: <IconTeam size={18} />, open: () => onOpenWorkspace('workspaceSettings') },
      { name: 'Password and security', group: 'Team workspace', icon: <IconLock size={18} />, open: () => onOpenWorkspace('security') },
      {
        name: 'Open workspace in browser', group: 'Team workspace', icon: <IconExternal size={18} />,
        open: () => onOpenWorkspace('overview', true),
      },
    ] : []),
    ...settingsPages.map(({ label, tab }) => ({
      name: label, group: 'Settings', icon: <IconSettings size={18} />, open: () => onNavigate(settingsRoute(tab)),
    })),
    { name: 'Keyboard shortcuts', group: 'Help', icon: <IconKeyboard size={18} />, open: onShowShortcuts },
  ];

  return (
    <>
      <SidebarFrame
        controls={controls}
        footer={
          <>
            <TrackerFooter collapsed={collapsed} />
            {shortcutError && <SidebarAlert>{shortcutError}</SidebarAlert>}
            {/* Here rather than beside the team pages, which can be scrolled out of sight. */}
            {linkError && <SidebarAlert>{linkError}</SidebarAlert>}
            <Profile linked={linked} unlinked={Boolean(info.data) && !linked} onNavigate={onNavigate}
              onOpenWorkspace={onOpenWorkspace} onLogOut={() => setLoggingOut(true)} />
          </>
        }
      >
        <LocalActivity onOpen={() => onNavigate('time')} />
        <Separator />
        <SidebarNav label="Main" labelHidden items={local} />
        <Separator />
        <SidebarNav label="Team workspace" items={team.filter((page) => page.id !== 'notifications')}>
          {!linked && (info.error
            ? <SidebarRetry label="Retry workspace link" onClick={() => void info.reload()} />
            : info.data && !collapsed ? <p className="web-side-note">Workspace links are unavailable in this build.</p> : null)}
        </SidebarNav>
      </SidebarFrame>
      {searchOpen && <PageSearch pages={pages} close={() => onSearch(false)} />}
      {loggingOut && <SignOutDialog onClose={() => setLoggingOut(false)} />}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Active time
// ---------------------------------------------------------------------------------------------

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
        ? <button type="button" className="web-heat__message" onClick={report.reload}>Activity unavailable · Retry</button>
        : null} />
  );
}

// ---------------------------------------------------------------------------------------------
// Footer
// ---------------------------------------------------------------------------------------------

function TrackerFooter({ collapsed }: { collapsed: boolean }) {
  const { data: status, error, reload } = useTrackerStatus();
  if (!status) return error
    ? <SidebarRetry label="Retry tracker status" onClick={() => void reload()} />
    : <p className="web-side-note" role="status"><span className={collapsed ? 'sp-visually-hidden' : undefined}>Checking tracker…</span></p>;
  const presentation = describeStatus(status, { formatTime: (ms) => clockTime(ms, currentTimeZone()) });
  const live = hasLiveSession(status) ? status.current : null;
  const lastMs = lastSessionMs(status);
  const app = live?.applicationName ?? status.lastTracked?.applicationName;
  const full = app ? `${presentation.label}: ${app}` : presentation.headline;
  return (
    <div className="app-tracker" aria-label="Tracking status" role="group">
      {collapsed ? (
        <SidebarTip text={live ? <>{full} · <LiveDuration startedAt={live.startedAt} /></> : full}>
          <span className="app-tracker__dot" role="img" aria-label={full}><StatusDot tone={presentation.tone} size="lg" /></span>
        </SidebarTip>
      ) : (
        <div className="app-tracker__state" title={presentation.headline}>
          <StatusLabel presentation={presentation} />
          {live && <span className="sp-truncate">{live.applicationName} · <LiveDuration startedAt={live.startedAt} /></span>}
          {!live && app && <span className="sp-truncate">{app}{lastMs !== null && <> · <span className="sp-num">{formatDuration(lastMs, 'clock')}</span></>}</span>}
        </div>
      )}
      <PauseControl state={status.state} size="sm" placement="top-start" compact={collapsed} />
    </div>
  );
}

interface ProfileProps extends Pick<SidebarProps, 'onNavigate' | 'onOpenWorkspace'> {
  linked: boolean;
  /** Known to have no workspace link, as opposed to not known yet. */
  unlinked: boolean;
  onLogOut: () => void;
}

export function profileItems(state: AccountStatus['state'] | undefined, { linked, unlinked, onNavigate, onOpenWorkspace, onLogOut }: ProfileProps): MenuItem[] {
  // An expired session still belongs to an account: signing in again and logging out both apply.
  const expired = state === 'sessionExpired';
  return [
    {
      id: 'notifications', label: 'Notifications', icon: <IconBell />, disabled: !linked,
      hint: unlinked ? 'Not in this build' : undefined, onSelect: () => onOpenWorkspace('notifications'),
    },
    {
      id: 'account', label: 'Account', icon: <IconUser />, hint: expired || state === 'signedOut' ? 'Sign in' : undefined,
      onSelect: () => onNavigate('settings/profile'),
    },
    ...(expired || state === 'signedIn' ? [{ id: 'log-out', label: 'Log out', icon: <IconSignOut />, separated: true, onSelect: onLogOut }] : []),
  ];
}

function Profile(props: ProfileProps) {
  const account = useAccount();
  const sync = useSyncStatus();
  const now = useNow(30_000);
  const user = account.data;
  const workspace = user && selectedWorkspace(user);
  const name = user?.displayName?.trim() || user?.email || 'This device';
  const initials = name.split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]).join('').toLocaleUpperCase();
  const label = sidebarSyncLabel({ account: user?.state, overview: sync.data, nowMs: now, formatCount: count });
  const failure = account.error ?? (user?.state === 'signedIn' ? sync.error : null);
  const status = failure ? 'Upload status unavailable' : label?.text ?? 'Checking…';
  // Every switch of application uploads: only a problem is worth a line, or it would flicker.
  const upToDate = !failure && user?.state === 'signedIn' && (sync.data?.phase === 'idle' || sync.data?.phase === 'syncing')
    && sync.data.rejectedCount === 0 && sync.data.workspaceId === workspace?.id;

  return (
    <SidebarProfile
      avatar={user?.userId ? initials : <IconMonitor size={17} />}
      name={name}
      email={user ? user.email ?? 'Not signed in' : failure ? 'Account status unavailable' : 'Checking account…'}
      detail={
        <span className="app-sync" data-emphasis={failure ? 'attention' : label?.emphasis}>
          {workspace && upToDate ? <><IconCheckCircle size={13} /><span>{workspace.name}</span></> : <span>{status}</span>}
        </span>
      }
      detailText={[workspace?.name, status].filter(Boolean).join('. ')}
      attention={Boolean(failure) || label?.emphasis === 'attention'}
      title={[name, workspace?.name, status, failure?.message ?? label?.title].filter(Boolean).join(' · ')}
      items={profileItems(user?.state, props)}
    />
  );
}

// ---------------------------------------------------------------------------------------------
// Page search
// ---------------------------------------------------------------------------------------------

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
