/** The notifications panel: over any page, from the profile menu, the phone's bell or the search. */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Badge, Banner, Button, Dialog, EmptyState, IconAlertCircle, IconButton, IconCalendar, IconChart, IconCheckCircle, IconClock,
  IconEye, IconPause, IconSettings, IconTasks, Skeleton, Tabs,
} from '@studio-pulse/ui';
import type { BadgeTone } from '@studio-pulse/ui';
import { formatDuration as duration } from '@studio-pulse/time-engine';
import { noticesKey, useNoticeTab, useNotificationFeed } from '../app/automation';
import { useWorkspace } from '../app/workspace';
import {
  digestDays, markAllNotificationsRead, markNotificationRead, noticeDetail, noticeDigest, noticeIn, noticePreview, notificationPage,
  NOTICE_LABELS, NOTICE_TABS, unreadIn,
} from '../lib/automation';
import type { NoticePage, NoticeTab, Notification } from '../lib/automation';
import { asProblem } from '../lib/errors';
import { formatDay, formatRelative, formatWhen } from '../lib/format';
import { invalidate, updateQueries } from '../lib/store';
import { ProblemBanner, useAction } from '../components/common';
import { notifyProblem } from '../components/notices';

const LOOK: Record<Notification['kind'], { icon: typeof IconTasks; tone: BadgeTone }> = {
  overdue: { icon: IconAlertCircle, tone: 'danger' },
  due_today: { icon: IconClock, tone: 'warning' },
  due_soon: { icon: IconCalendar, tone: 'info' },
  assigned: { icon: IconTasks, tone: 'info' },
  review: { icon: IconEye, tone: 'info' },
  awaiting_review: { icon: IconEye, tone: 'warning' },
  inactive: { icon: IconPause, tone: 'warning' },
  completed: { icon: IconCheckCircle, tone: 'success' },
  daily: { icon: IconChart, tone: 'neutral' },
  weekly: { icon: IconChart, tone: 'neutral' },
};

const EMPTY: Record<NoticeTab, { title: string; text: string }> = {
  all: { title: 'You’re all caught up', text: 'Task updates, reminders and the summaries you turned on appear here. Only you see them.' },
  deadlines: { title: 'No deadline reminders', text: 'Your tasks that are due soon, due today or overdue appear here.' },
  updates: { title: 'No task updates', text: 'Assignments, reviews and finished tasks appear here.' },
  summaries: { title: 'No summaries', text: 'Daily and weekly summaries appear here once you turn them on in the settings above.' },
};

const isSummary = (item: Notification) => item.kind === 'daily' || item.kind === 'weekly';

/** The pages after the first. A new `list` number means they belong to a list that is gone. */
interface Older {
  readonly list: number;
  /** 'Load older' was used, so a row pushed off the first page belongs here. */
  readonly started: boolean;
  readonly rows: readonly Notification[];
  readonly more: boolean;
}
const NO_OLDER = { started: false, rows: [], more: true } as const;

export function NotificationsPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { client, workspace, user, nav } = useWorkspace();
  const feed = useNotificationFeed();
  const marking = useAction();
  const loading = useAction();
  // Reading one has its own pending set, so opening a notice always marks it read, whatever else is running.
  const [saving, setSaving] = useState<ReadonlySet<string>>(() => new Set());
  const savingRef = useRef(new Set<string>());
  const [tab, setTab] = useState<NoticeTab>('all');
  const [older, setOlder] = useState<Older>({ list: 0, ...NO_OLDER });
  const [summary, setSummary] = useState<Notification | null>(null);
  const show = (next: NoticeTab) => {
    setTab(next);
    setOlder(({ list }) => ({ list: list + 1, ...NO_OLDER }));
  };
  // Back closes the panel under an open summary: it goes too.
  if (!open && summary) setSummary(null);

  const own = useNoticeTab(tab);
  const page = useMemo(() => own.data ?? noticePreview(feed.data, tab), [own.data, feed.data, tab]);
  const problem = own.problem ?? feed.problem;
  const reload = async () => { await Promise.all([feed.reload(), own.reload()]); };

  // New notices push rows off the first page. From the first 'Load older' on, those rows move into
  // the older ones, so nothing disappears between the two.
  const lastPage = useRef<{ list: number; items: readonly Notification[] }>({ list: 0, items: [] });
  useEffect(() => {
    if (!page) return;
    const { list, items } = lastPage.current;
    const onPage = new Set(page.items.map((item) => item.id));
    setOlder((now) => {
      if (!now.started) return now;
      if (page.items.length === 0) return { ...now, ...NO_OLDER };
      const kept = now.rows.filter((item) => !onPage.has(item.id));
      const known = new Set(kept.map((item) => item.id));
      const slid = list === now.list ? items.filter((item) => !onPage.has(item.id) && !known.has(item.id)) : [];
      return { ...now, rows: [...slid, ...kept] };
    });
    lastPage.current = { list: older.list, items: page.items };
  }, [page, older.list]);

  // The first page has the newest copy of a row that is in both.
  const pageIds = new Set(page?.items.map((item) => item.id));
  const items = [...(page?.items ?? []), ...older.rows.filter((item) => !pageIds.has(item.id))];
  const hasMore = older.started ? older.more : page?.hasMore;
  // The count leaves out what is beyond its newest 1,000, so a listed one is enough.
  const canMark = unreadIn(feed.data, tab) > 0 || items.some((item) => !item.read_at);

  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => { panel.current?.scrollTo({ top: 0 }); }, [older.list]);

  // 'Mark all read' and 'Load older' go away with their last use, and would drop the focus out of
  // the panel: it moves to the first notice that was loaded, or to the list.
  const focusNext = useRef(-1);
  useEffect(() => {
    const focused = document.activeElement;
    if (!open || (focused !== document.body && !focused?.matches(':disabled'))) return;
    const rows = panel.current?.querySelectorAll<HTMLElement>('.web-inbox__item > :first-child');
    const next = rows?.[focusNext.current];
    (next instanceof HTMLButtonElement ? next : panel.current)?.focus();
  }, [open, canMark, hasMore]);

  /** The server has it: change these notices wherever they are listed, then get the new counts. */
  async function saved(changed: (item: Notification) => boolean, read_at: string | null) {
    const mark = (rows: readonly Notification[]) => rows.map((row) => (changed(row) ? { ...row, read_at } : row));
    setOlder((now) => ({ ...now, rows: mark(now.rows) }));
    const key = noticesKey(workspace.id, user.id);
    updateQueries<NoticePage>(key, (current) => ({ ...current, items: mark(current.items) }));
    invalidate(key, (one) => one !== key);
    await feed.reload();
  }

  async function read(item: Notification, value: boolean) {
    if (savingRef.current.has(item.id)) return;
    savingRef.current.add(item.id);
    setSaving(new Set(savingRef.current));
    try {
      await markNotificationRead(client, workspace.id, user.id, item.id, value);
      await saved((row) => row.id === item.id, value ? new Date().toISOString() : null);
    } catch (error) {
      notifyProblem(asProblem(error));
    } finally {
      savingRef.current.delete(item.id);
      setSaving(new Set(savingRef.current));
    }
  }

  function openNotice(item: Notification) {
    if (isSummary(item)) setSummary(item);
    else if (item.task_id) nav.openTask(item.task_id);
    else if (item.project_id) nav.navigate({ name: 'project', id: item.project_id });
    if (!item.read_at) void read(item, true);
  }

  async function markAll() {
    focusNext.current = -1;
    await marking.run(async () => {
      await markAllNotificationsRead(client, workspace.id, user.id, tab);
      await saved((row) => !row.read_at && noticeIn(row, tab), new Date().toISOString());
    }, 'Notifications marked as read.');
  }

  async function loadMore() {
    const last = items.at(-1);
    if (!last) return;
    const { list } = older;
    focusNext.current = items.length;
    setOlder((now) => ({ ...now, started: true }));
    const next = await loading.run(() => notificationPage(client, workspace.id, user.id, last, tab));
    if (!next) return;
    setOlder((now) => {
      if (now.list !== list) return now;
      const known = new Set(now.rows.map((row) => row.id));
      return { ...now, rows: [...now.rows, ...next.items.filter((row) => !known.has(row.id))], more: next.hasMore };
    });
  }

  return (
    <>
      {/* Kept mounted, so closing it gives the focus back to the notice; and before the panel, so
          closing both gives it back to the page. */}
      <Dialog open={summary !== null} onClose={() => setSummary(null)} title={summary ? NOTICE_LABELS[summary.kind] : 'Summary'} size="lg">
        {summary ? <DigestBody item={summary} onOpenTask={(id) => { setSummary(null); nav.openTask(id); }} /> : null}
      </Dialog>
      <Dialog
        placement="side" open={open} onClose={onClose} onClosed={() => show('all')} title="Notifications" className="web-inbox"
        actions={
          <>
            <Button variant="link" pending={marking.pending} disabled={!canMark} onClick={() => void markAll()}>Mark all read</Button>
            <IconButton size="sm" label="Notification settings" icon={<IconSettings size={16} />} onClick={() => nav.navigate({ name: 'automation' })} />
          </>
        }
      >
        <Tabs
          label="Kind of notification" value={tab} onValueChange={show} panelClassName="web-inbox__panel" panelRef={panel}
          items={(Object.keys(NOTICE_TABS) as NoticeTab[]).map((value) => ({
            value, label: <TabLabel text={NOTICE_TABS[value].label} unread={unreadIn(feed.data, value)} />,
          }))}
        >
          {problem ? <ProblemBanner problem={problem} onRetry={() => void reload()} /> : null}
          {!page && !problem ? <LoadingNotices /> : null}
          {page && items.length === 0 ? <EmptyState title={EMPTY[tab].title}>{EMPTY[tab].text}</EmptyState> : null}
          {items.length > 0 ? (
            <ol className="web-inbox__list" aria-label={`${NOTICE_TABS[tab].label} notifications`}>
              {items.map((item) => (
                <NoticeRow key={item.id} item={item} saving={saving.has(item.id)}
                  onOpen={() => openNotice(item)} onRead={() => void read(item, !item.read_at)} />
              ))}
            </ol>
          ) : null}
          {hasMore ? <Button className="web-inbox__more" pending={loading.pending} onClick={() => void loadMore()}>Load older</Button> : null}
        </Tabs>
      </Dialog>
    </>
  );
}

function TabLabel({ text, unread }: { text: string; unread: number }) {
  if (unread === 0) return text;
  return (
    <>
      {text}
      <span className="web-inbox__count" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>
      <span className="sp-visually-hidden">, {unread} unread</span>
    </>
  );
}

function NoticeRow({ item, saving, onOpen, onRead }: { item: Notification; saving: boolean; onOpen: () => void; onRead: () => void }) {
  const { icon: Icon, tone } = LOOK[item.kind];
  const label = NOTICE_LABELS[item.kind];
  const canOpen = isSummary(item) || item.task_id !== null || item.project_id !== null;
  const detail = canOpen ? noticeDetail(item) : 'Related work is no longer available.';
  const toggle = item.read_at ? 'Mark unread' : 'Mark read';
  const content = (
    <>
      <span className="web-inbox__icon" data-tone={tone}><Icon size={16} /></span>
      <span className="web-inbox__text">
        {item.read_at ? null : <span className="sp-visually-hidden">Unread. </span>}
        <span className="web-inbox__title">{item.title}</span>
        {detail ? <span className="web-inbox__detail">{detail}</span> : null}
        <span className="web-inbox__meta">
          <time dateTime={item.created_at} title={formatWhen(item.created_at)}>{formatRelative(item.created_at)}</time>
          {/* A summary's title already says what it is. */}
          {label === item.title ? null : <Badge tone={tone}>{label}</Badge>}
        </span>
      </span>
    </>
  );
  return (
    <li className="web-inbox__item" data-unread={!item.read_at || undefined}>
      {canOpen
        ? <button type="button" className="web-inbox__notice" onClick={onOpen}>{content}</button>
        : <div className="web-inbox__notice">{content}</div>}
      <IconButton className="web-inbox__mark" size="sm" label={`${toggle}: ${item.title}`} title={toggle} pending={saving}
        icon={<span className="web-inbox__dot" />} onClick={onRead} />
    </li>
  );
}

function LoadingNotices() {
  return (
    <div className="web-inbox__list" role="status" aria-label="Loading your notifications">
      {[62, 48, 70, 55].map((width, i) => (
        <div className="web-inbox__item" key={width}>
          <div className="web-inbox__notice">
            <Skeleton width={30} height={30} radius={8} delay={i * 0.06} />
            <span className="web-inbox__text">
              <Skeleton width={`${width}%`} height={12} delay={i * 0.06} />
              <Skeleton width="38%" height={12} delay={i * 0.06} />
              <Skeleton width="54%" height={18} delay={i * 0.06} />
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

/** What a summary's notice opens. */
export function DigestBody({ item, onOpenTask }: { item: Notification; onOpenTask: (id: string) => void }) {
  const digest = noticeDigest(item);
  if (!digest) return <Banner tone="warning" title="Summary unavailable">This summary uses an unsupported format.</Banner>;
  // Labels follow what the stored figures measure (formatVersion 1 field names are unchanged):
  // completedInPeriod counts tasks still done and assigned to you when the summary was generated;
  // `unassigned` is time with no project and no task, which the rest of the app calls Unattributed.
  return (
    <div className="web-digest">
      <div>
        <p>{digestDays(digest)} · {digest.timeZone}</p>
        <p className="web-automation-hint">{digest.measurement} Task figures reflect the generation time.</p>
      </div>
      <dl className="web-digest-facts">
        <div><dt>Active application time</dt><dd>{duration(digest.time.activeMs)}</dd></div>
        <div><dt>Foreground application time</dt><dd>{duration(digest.time.foregroundMs)}</dd></div>
        <div><dt>Unattributed active time</dt><dd>{duration(digest.unassigned.activeMs)}</dd></div>
        <div><dt>Your tasks completed in period (still done)</dt><dd>{digest.completedInPeriod}</dd></div>
        <div><dt>In progress now</dt><dd>{digest.currentTasks.counts.in_progress}</dd></div>
        <div><dt>Awaiting review now</dt><dd>{digest.currentTasks.awaitingReview}</dd></div>
        <div><dt>Overdue now</dt><dd>{digest.currentTasks.overdue}</dd></div>
      </dl>
      <DigestList title="Upcoming and overdue work" rows={digest.upcoming.map((task) => ({
        key: task.id,
        name: <Button variant="link" onClick={() => onOpenTask(task.id)}>{task.title}</Button>,
        value: <>{task.overdue ? <Badge tone="danger">Overdue</Badge> : null} {task.dueDate ? formatDay(task.dueDate) : null}</>,
      }))} />
      <DigestList title="Application distribution" rows={digest.applications.map((app) => ({
        key: app.id ?? '', name: app.name, value: `${duration(app.activeMs)} active · ${duration(app.idleMs)} idle`,
      }))} />
      <DigestList title="Your tasks by project" rows={digest.projects.map((project) => ({
        key: project.key, name: project.label,
        value: `${project.tasksDone}/${project.tasksTotal} of your tasks done now · ${duration(project.time?.activeMs ?? 0)} active`,
      }))} />
      {digest.kind === 'weekly' ? (
        <DigestList title="Daily active time" rows={digest.days.map((day) => ({
          key: day.day ?? '', name: day.day ? formatDay(day.day) : null, value: duration(day.activeMs),
        }))} />
      ) : null}
      <p className="web-automation-hint">Generated {formatWhen(digest.generatedAt)}. Delayed offline tracking uploads may appear in a later report.</p>
    </div>
  );
}

function DigestList({ title, rows }: { title: string; rows: readonly { key: string; name: ReactNode; value: ReactNode }[] }) {
  if (rows.length === 0) return null;
  return (
    <section>
      <h3>{title}</h3>
      <ul>
        {rows.map(({ key, name, value }) => <li key={key}><span>{name}</span><span>{value}</span></li>)}
      </ul>
    </section>
  );
}
