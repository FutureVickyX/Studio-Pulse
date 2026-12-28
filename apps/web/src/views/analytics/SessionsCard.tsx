/**
 * Recent sessions: the viewer's own synced sessions in the range under the page's Project and
 * Application filters, one row per application, the one used last first. A row with several
 * sessions opens over them. Own rows only; another person's sessions are never listed here,
 * whatever the workspace's visibility.
 */

import { Fragment, useId, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Card, Checkbox, IconButton, IconChevronDown, IconChevronLeft, IconChevronRight, IconClock, SkeletonLines } from '@studio-pulse/ui';

import { formatDuration } from '../../lib/format';
import { UI_LOCALE } from '../../lib/locale';
import { ProblemBanner } from '../../components/common';

import { SESSIONS_PER_PAGE } from './models';
import type { PageRange, SessionGroup, SessionRow, SourceState } from './models';
import { CardBody } from './shared';

/** Application and Kind (one cell in a stacked row), Day, Start–end, Duration, Project / task. */
const COLUMNS = 6;

/** A session's own columns: all but the application. */
function SessionCells({ row }: { row: SessionRow }) {
  return (
    <>
      <td>
        <span className={`web-session__kind web-session__kind--${row.kind}`}>{row.kind === 'active' ? 'Active' : 'Idle'}</span>
      </td>
      <td className="web-table__nowrap">{row.dayLabel}</td>
      <td className="web-table__num">{`${row.timeText}${row.endDayLabel ? ` (${row.endDayLabel})` : ''}`}</td>
      <td className="web-table__num">{formatDuration(row.durationMs)}</td>
      <td>{row.unattributed ? <span className="web-muted">{row.work}</span> : row.work}</td>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------------------------

interface PagerProps {
  /** What the pages hold: "apps", "Figma sessions". */
  what: string;
  range: PageRange;
  onPrevious: () => void;
  onNext: () => void;
}

/** "‹ 1–10 of 24 ›"; nothing while everything fits on one page. */
function Pager({ what, range, onPrevious, onNext }: PagerProps) {
  const previous = useRef<HTMLButtonElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const hasPrevious = range.first > 1;
  // An arrow that reaches the end is disabled and would drop the keyboard's place: the other takes it.
  useLayoutEffect(() => {
    if (!range.hasNext && document.activeElement === next.current) previous.current?.focus();
    else if (!hasPrevious && document.activeElement === previous.current) next.current?.focus();
  }, [range.hasNext, hasPrevious]);
  if (!hasPrevious && !range.hasNext) return null;
  const count = (value: number) => value.toLocaleString(UI_LOCALE);
  return (
    <div className="web-pager">
      <IconButton ref={previous} size="sm" icon={<IconChevronLeft size={16} />} label={`Previous ${what}`} disabled={!hasPrevious} onClick={onPrevious} />
      <span aria-live="polite">{`${count(range.first)}–${count(range.last)} of ${count(range.total)}`}</span>
      <IconButton ref={next} size="sm" icon={<IconChevronRight size={16} />} label={`Next ${what}`} disabled={!range.hasNext} onClick={onNext} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The sessions of an opened row
// ---------------------------------------------------------------------------------------------

export interface SessionPageRowsProps extends SourceState {
  /** The id its row's button names (`aria-controls`). */
  id: string;
  application: string;
  /** `sessionRows(...)`: one page, newest first. */
  rows: ReadonlyArray<SessionRow>;
  /** `sessionPage(...)`: where this page is among the application's sessions. */
  page: PageRange;
  onPrevious: () => void;
  onNext: () => void;
  /** Another page is on its way: this one is dimmed. */
  stale?: boolean;
}

export function SessionPageRows({ id, application, rows, page, onPrevious, onNext, loading, problem, onRetry, stale = false }: SessionPageRowsProps) {
  return (
    <tbody id={id} className="web-table__opened" aria-label={`${application} sessions`} data-stale={stale || undefined}>
      {loading ? (
        <tr>
          <td colSpan={COLUMNS}>
            <SkeletonLines lines={3} label={`Loading ${application} sessions`} />
          </td>
        </tr>
      ) : null}
      {rows.map((row) => (
        <tr key={row.id}>
          <th scope="row">
            <span className="sp-visually-hidden">{application}</span>
          </th>
          <SessionCells row={row} />
        </tr>
      ))}
      {problem ? (
        <tr>
          <td colSpan={COLUMNS}>
            <ProblemBanner problem={problem} {...(onRetry ? { onRetry } : {})} title="Couldn’t load these sessions" />
          </td>
        </tr>
      ) : null}
      {page.first > 1 || page.hasNext ? (
        <tr>
          <td colSpan={COLUMNS}>
            <Pager what={`${application} sessions`} range={page} onPrevious={onPrevious} onNext={onNext} />
          </td>
        </tr>
      ) : null}
    </tbody>
  );
}

// ---------------------------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------------------------

export interface RecentSessionsCardProps extends SourceState {
  /** `sessionGroups(...)`: every application with sessions here, the one used last first. */
  groups: ReadonlyArray<SessionGroup>;
  /** The page shown, from 0; past the end shows the last one. */
  page: number;
  onPageChange: (page: number) => void;
  /** The applications whose rows are open. */
  open: ReadonlyArray<string>;
  onToggle: (applicationId: string) => void;
  /** The sessions under an open row: a `<tbody>` with this id (`SessionPageRows`). */
  renderSessions: (group: SessionGroup, id: string) => ReactNode;
  /** The reporting zone the start and end times are shown in. */
  timeZone: string;
  /** Only sessions with no project and no task: the card's toggle or the page's Unattributed filter. */
  onlyUnattributed: boolean;
  onOnlyUnattributedChange: (next: boolean) => void;
  /**
   * Offer "Only unattributed": only while the page has no project filter (with a project it could
   * only empty the list; under Unattributed it is already so).
   */
  showUnattributedToggle?: boolean;
  /** The page's project filter the list follows, by name, or null for all projects (or Unattributed). */
  projectName?: string | null;
  /** The page's application filter the list follows, by name, or null for every application. */
  applicationName?: string | null;
  stale?: boolean;
}

/** The card's description: whose sessions, under which filters, in which zone. */
export function sessionsDescription(input: {
  readonly timeZone: string;
  readonly onlyUnattributed: boolean;
  readonly projectName: string | null;
  readonly applicationName: string | null;
}): string {
  const which = input.onlyUnattributed ? 'unattributed sessions' : 'sessions';
  const project = input.projectName === null ? '' : ` on ${input.projectName}`;
  const application = input.applicationName === null ? '' : ` in ${input.applicationName}`;
  return `Your own ${which} in this range${project}${application}, one row per app, latest first. Times are in ${input.timeZone}.`;
}

export function RecentSessionsCard({
  groups,
  page,
  onPageChange,
  open,
  onToggle,
  renderSessions,
  timeZone,
  onlyUnattributed,
  onOnlyUnattributedChange,
  showUnattributedToggle = true,
  projectName = null,
  applicationName = null,
  loading,
  problem,
  onRetry,
  stale = false,
}: RecentSessionsCardProps) {
  const id = useId();
  const current = Math.max(0, Math.min(page, Math.ceil(groups.length / SESSIONS_PER_PAGE) - 1));
  const from = current * SESSIONS_PER_PAGE;
  const shown = groups.slice(from, from + SESSIONS_PER_PAGE);
  const last = from + shown.length;

  return (
    <Card
      title="Recent sessions"
      description={sessionsDescription({ timeZone, onlyUnattributed, projectName, applicationName })}
      headingLevel={2}
      actions={
        showUnattributedToggle ? <Checkbox checked={onlyUnattributed} onChange={onOnlyUnattributedChange} label="Only unattributed" /> : undefined
      }
    >
      <CardBody
        loading={loading}
        loadingLabel="Loading sessions"
        skeletonLines={6}
        problem={problem}
        onRetry={onRetry}
        problemTitle="Couldn’t load your sessions"
        empty={groups.length === 0}
        emptyTitle={onlyUnattributed ? 'No unattributed sessions in this range' : 'No sessions in this range'}
        emptyText={
          onlyUnattributed
            ? 'Every session of yours in this range has a project or a task.'
            : 'Sessions appear here after they end and sync from the desktop app.'
        }
        emptyIcon={<IconClock size={20} />}
      >
        <div className="web-table-wrap" role="region" aria-labelledby={`${id}-caption`} tabIndex={0}>
          <table className="web-table web-table--stacked" data-stale={stale || undefined}>
            <caption id={`${id}-caption`} className="sp-visually-hidden">
              {`Your sessions, one row per app, latest first${onlyUnattributed ? ', unattributed only' : ''}`}
            </caption>
            <thead>
              <tr>
                <th scope="col">Application</th>
                <th scope="col">Kind</th>
                <th scope="col">Day</th>
                <th scope="col" className="web-table__num">Start–end</th>
                <th scope="col" className="web-table__num">Duration</th>
                <th scope="col">Project / task</th>
              </tr>
            </thead>
            {shown.map((group) => {
              if (group.sessions === 1) {
                return (
                  <tbody key={group.applicationId}>
                    <tr>
                      <th scope="row">{group.application}</th>
                      <SessionCells row={group.latest} />
                    </tr>
                  </tbody>
                );
              }
              const isOpen = open.includes(group.applicationId);
              const sessionsId = `${id}-${group.applicationId}`;
              return (
                <Fragment key={group.applicationId}>
                  <tbody>
                    {/* The whole row opens it. The button's own clicks, keyboard ones too, arrive here. */}
                    <tr className="web-table__stack" onClick={() => onToggle(group.applicationId)}>
                      <th scope="row" colSpan={2}>
                        <button type="button" aria-expanded={isOpen} aria-controls={isOpen ? sessionsId : undefined}>
                          <span>{group.application}</span>
                          <span className="web-table__count">{`${group.sessions.toLocaleString(UI_LOCALE)} sessions`}</span>
                          <IconChevronDown size={14} />
                        </button>
                      </th>
                      <td className="web-table__nowrap">{group.latest.dayLabel}</td>
                      <td className="web-table__num">{`Latest ${group.latest.startText}`}</td>
                      <td className="web-table__num" title="In this range">{formatDuration(group.totalMs)}</td>
                      <td />
                    </tr>
                  </tbody>
                  {isOpen ? renderSessions(group, sessionsId) : null}
                </Fragment>
              );
            })}
          </table>
        </div>
        <Pager
          what="apps"
          range={{ first: from + 1, last, total: groups.length, hasNext: last < groups.length }}
          onPrevious={() => onPageChange(current - 1)}
          onNext={() => onPageChange(current + 1)}
        />
      </CardBody>
    </Card>
  );
}
