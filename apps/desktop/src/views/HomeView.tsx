import { useState } from 'react';
import type { Route, TrackerStatus } from '@studio-pulse/shared-types';
import { currentTimeZone, formatDuration } from '@studio-pulse/time-engine';
import { Banner, Button, Card, EmptyState, IconApps, IconPulse, Skeleton, SkeletonLines } from '@studio-pulse/ui';
import { ErrorBanner, InlineError, LiveDuration, PageHeader, StatusLabel } from '../components/common';
import { PauseControl } from '../components/PauseControl';
import {
  ApplicationBars,
  IntervalList,
  MeasurementNote,
  UsageStats,
  useApplicationColors,
} from '../components/report';
import { useReport } from '../hooks/useEvents';
import { useApplications, useSettings, useTrackerStatus } from '../hooks/useLive';
import { useToolHistory } from '../hooks/useToolHistory';
import { toCommandError } from '../lib/api';
import type { ApiError } from '../lib/api';
import { clockTime, longDate } from '../lib/format';
import { describeStatus, hasLiveSession, lastSessionMs } from '../lib/status';
import { GettingStarted } from './GettingStarted';

const HOME_APP_LIMIT = 4;

export function HomeView({ onNavigate, onSignIn }: { onNavigate: (route: Route) => void; onSignIn: () => void }) {
  const report = useReport('today');
  const applications = useApplications();
  const settings = useSettings();
  // The colours of Activities, so an application looks the same on both pages.
  const toolHistory = useToolHistory();
  const colors = useApplicationColors(report.summary, applications.data, toolHistory.history);
  const tracking = settings.data?.tracking;
  const idleMinutes = tracking?.idleTimeoutMinutes ?? null;
  const idleDetection = tracking?.pauseWhenIdle ?? true;
  const summary = report.summary;
  const empty = summary !== null && summary.timeline.length === 0;
  const waiting = report.loading || (summary !== null && !empty && toolHistory.pending);

  return (
    <div className="app-page">
      <PageHeader
        title="Home"
        subtitle={<span className="sp-num">Today · {longDate(report.anchorMs, report.timeZone)}</span>}
        actions={<Button size="sm" onClick={() => onNavigate('time')}>Open Activities</Button>}
      />

      <StatusHero />

      <GettingStarted onNavigate={onNavigate} onSignIn={onSignIn} recordedToday={summary !== null && !empty} />

      {report.error ? (
        <ErrorBanner title="Today’s activity could not be loaded" error={report.error} onRetry={report.reload} />
      ) : null}

      <UsageStats
        summary={summary}
        loading={report.loading}
        stale={report.stale}
        idleMinutes={idleMinutes}
        idleDetection={idleDetection}
      />

      {waiting ? (
        <Card title="Today’s activity">
          <Skeleton height={60} />
        </Card>
      ) : summary ? (
        empty ? (
          <Card>
            <EmptyState icon={<IconPulse size={18} />} title="Nothing recorded yet today">
              Open Figma, Photoshop, Blender… time appears here within a few seconds.
            </EmptyState>
          </Card>
        ) : (
          <div className="app-grid-2">
            <Card title="Top applications" description="Active time today, with idle time hatched">
              <ApplicationBars summary={summary} limit={HOME_APP_LIMIT} stale={report.stale} />
            </Card>
            <Card title="Recent intervals" flush>
              <IntervalList summary={summary} colors={colors} timeZone={report.timeZone} limit={4} />
            </Card>
          </div>
        )
      ) : !report.error ? (
        <Card>
          <SkeletonLines lines={4} />
        </Card>
      ) : null}

      {summary && summary.excludedApplicationIds.length > 0 ? (
        <Banner tone="neutral" compact>
          {summary.excludedApplicationIds.length === 1
            ? '1 application is hidden from reports.'
            : `${summary.excludedApplicationIds.length} applications are hidden from reports.`}{' '}
          <button type="button" className="app-link" onClick={() => onNavigate('settings/applications')}>
            Manage applications
          </button>
        </Banner>
      ) : null}

      {applications.data && applications.data.every((app) => !app.enabled) ? (
        <Banner
          tone="warning"
          title="No applications are tracked"
          action={
            <Button size="sm" icon={<IconApps size={14} />} onClick={() => onNavigate('settings/applications')}>
              Choose apps
            </Button>
          }
        >
          Turn on at least one application in Settings › Applications.
        </Banner>
      ) : null}

      <MeasurementNote idleMinutes={idleMinutes} idleDetection={idleDetection} />
    </div>
  );
}

/** Current state for every TrackerState, with a one-line explanation. */
function StatusHero() {
  const { data: status, error, reload } = useTrackerStatus();
  if (error && !status) {
    return <ErrorBanner title="Tracker status is unavailable" error={error} onRetry={() => void reload()} />;
  }
  if (!status) {
    return (
      <section className="app-hero" aria-busy="true" aria-label="Tracker status">
        <SkeletonLines lines={2} label="Loading tracker status" />
      </section>
    );
  }
  return <StatusHeroBody status={status} />;
}

function StatusHeroBody({ status }: { status: TrackerStatus }) {
  const timeZone = currentTimeZone();
  const presentation = describeStatus(status, { formatTime: (ms) => clockTime(ms, timeZone) });
  const live = hasLiveSession(status) && status.current;
  const lastMs = lastSessionMs(status);
  return (
    <section className="app-hero" data-state={status.state} aria-label="Tracker status">
      <div className="app-hero__main">
        <StatusLabel presentation={presentation} className="app-status-label" />
        <p className="app-hero__headline sp-truncate">{presentation.headline}</p>
        <p className="app-hero__explanation">{presentation.explanation}</p>
      </div>
      <div className="app-hero__side">
        {live ? (
          <div className="app-hero__timer">
            <span className="app-hero__timer-label">{status.current?.kind === 'idle' ? 'Idle for' : 'This session'}</span>
            <LiveDuration startedAt={live.startedAt} className="app-hero__clock sp-num" />
          </div>
        ) : lastMs !== null ? (
          <div className="app-hero__timer">
            <span className="app-hero__timer-label">Last session</span>
            <span className="app-hero__clock sp-num">{formatDuration(lastMs, 'clock')}</span>
          </div>
        ) : null}
        {status.state === 'disabled' ? <TurnTrackingOn /> : <PauseControl state={status.state} placement="bottom-end" />}
      </div>
    </section>
  );
}

function TurnTrackingOn() {
  const settings = useSettings();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  return (
    <>
      <Button
        size="sm"
        variant="primary"
        pending={pending}
        onClick={async () => {
          setPending(true);
          setError(null);
          try {
            await settings.update({ tracking: { enabled: true } });
          } catch (caught) {
            setError(toCommandError(caught));
          } finally {
            setPending(false);
          }
        }}
      >
        Turn tracking on
      </Button>
      <InlineError error={error} />
    </>
  );
}
