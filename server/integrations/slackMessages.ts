/** The words of a Slack message. Everything a person typed is escaped, so it can't mention or link. */

import { formatDuration } from '@studio-pulse/time-engine';

import { NOTICE_LABELS } from '../../apps/web/src/lib/automation';
import { formatDay } from '../../apps/web/src/lib/format';
import { PROJECT_STATUS_LABEL, TASK_STATUS_LABEL } from '../../apps/web/src/lib/model';
import { DELIVERABLE_STATUS_LABEL, MILESTONE_STATUS_LABEL } from '../../apps/web/src/lib/projectModel';
import { isObject, text } from './request';

/** One Slack delivery: a project event, or a member's own notification (which has a title). */
export interface SlackItem {
  kind: string;
  subjectId: string | null;
  projectId: string | null;
  title: string | null;
  data: Record<string, unknown>;
}

const TITLE_LIMIT = 140;

/** https://docs.slack.dev/messaging/formatting-message-text#escaping */
export function escapeSlack(value: string, limit = TITLE_LIMIT): string {
  const points = Array.from(value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim());
  const clipped = points.length > limit ? `${points.slice(0, limit - 1).join('')}…` : points.join('');
  return clipped.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function link(webUrl: string, hash: string, label: string): string {
  return `<${webUrl}${hash}|${escapeSlack(label)}>`;
}

function field(value: unknown, key: string): string | null {
  return isObject(value) ? text(value[key]) : null;
}

const STATUS_LABELS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  project: PROJECT_STATUS_LABEL,
  task: TASK_STATUS_LABEL,
  milestone: MILESTONE_STATUS_LABEL,
  deliverable: DELIVERABLE_STATUS_LABEL,
};
const TABS: Readonly<Record<string, string>> = { milestone: '/milestones', deliverable: '/deliverables' };

/** Where the web app shows the subject of an event or a notification. */
export function subjectHash(subject: string, subjectId: string | null, projectId: string | null): string {
  const project = projectId ? `#/projects/${projectId}${TABS[subject] ?? ''}` : '#/tasks/all';
  return subject === 'task' && subjectId ? `${project}?task=${subjectId}` : project;
}

function sentence(webUrl: string, item: SlackItem): string {
  const [subject = '', action = ''] = item.kind.split('.');
  const row = isObject(item.data[subject]) ? item.data[subject] : {};
  const title = text(row.title) ?? text(row.name) ?? 'Untitled';
  const named = link(webUrl, subjectHash(subject, item.subjectId, item.projectId), title);
  const noun = subject === 'task' ? '' : `${subject.charAt(0).toUpperCase()}${subject.slice(1)} `;
  const due = text(row.dueDate) ?? text(row.targetDate);
  const change = isObject(item.data.change) ? item.data.change : {};
  const status = (value: unknown) => STATUS_LABELS[subject]?.[text(value) ?? ''] ?? 'another status';
  const assignee = field(row.assignee, 'name');
  switch (action) {
    case 'created': {
      const details = [assignee && `assigned to ${escapeSlack(assignee)}`, due && `due ${formatDay(due)}`].filter(Boolean);
      return [`New ${subject}: ${named}`, ...details].join(', ');
    }
    case 'assigned':
      return `${named} is assigned to ${escapeSlack(assignee ?? 'someone')}`;
    case 'completed':
      return `${named} is done`;
    case 'status_changed':
      return `${noun}${named} moved from ${status(change.from)} to ${status(change.to)}`;
    case 'due_date_changed':
    case 'rescheduled':
      return due ? `${noun}${named} is now due ${formatDay(due)}` : `${noun}${named} no longer has a date`;
    case 'deleted':
      return `Task deleted: ${escapeSlack(title)}`;
    case 'archived':
      return `${noun}${named} was archived`;
    case 'restored':
      return `${noun}${named} was restored`;
    default:
      return `${noun}${named} changed`;
  }
}

/** The events of one channel, one line each. */
export function channelMessage(webUrl: string, items: readonly SlackItem[]): string {
  const created = new Set(items.filter((item) => item.kind === 'task.created').map((item) => item.subjectId));
  return items
    // "New task: …, assigned to …" already says it.
    .filter((item) => !(item.kind === 'task.assigned' && created.has(item.subjectId)))
    .map((item) => {
      const project = item.kind.startsWith('project.') ? null : field(item.data.project, 'name');
      const actor = field(item.data.actor, 'name');
      return [
        ...(project ? [`*${escapeSlack(project, 80)}*`] : []),
        sentence(webUrl, item),
        ...(actor ? [escapeSlack(actor, 80)] : []),
      ].join(' · ');
    })
    .join('\n');
}

function summary(webUrl: string, item: SlackItem): string {
  const digest = item.data;
  const time = isObject(digest.time) ? digest.time : {};
  const days = [...new Set([text(digest.fromDay), text(digest.toDay)])].filter((day): day is string => day !== null);
  const done = typeof digest.completedInPeriod === 'number' ? digest.completedInPeriod : 0;
  const next = (Array.isArray(digest.upcoming) ? digest.upcoming : []).filter(isObject).slice(0, 5);
  return [
    [`*${NOTICE_LABELS[item.kind === 'daily' ? 'daily' : 'weekly']}*`, days.map((day) => formatDay(day)).join(' – ')].filter(Boolean).join(' · '),
    `${formatDuration(typeof time.activeMs === 'number' ? time.activeMs : 0)} active · ${done} ${done === 1 ? 'task' : 'tasks'} completed`,
    ...(next.length > 0 ? ['Coming up:'] : []),
    ...next.map((task) => {
      const due = text(task.dueDate);
      return `• ${link(webUrl, subjectHash('task', text(task.id), null), text(task.title) ?? 'Untitled')}${due ? ` · due ${formatDay(due)}` : ''}`;
    }),
    `<${webUrl}#/|Open Studio Pulse>`,
  ].join('\n');
}

/** A member's own notifications, in one direct message. */
export function directMessage(webUrl: string, items: readonly SlackItem[]): string {
  return items
    .map((item) => {
      if (item.kind === 'daily' || item.kind === 'weekly') return summary(webUrl, item);
      const label = (NOTICE_LABELS as Readonly<Record<string, string>>)[item.kind] ?? 'Notification';
      const project = field(item.data, 'projectName');
      return [
        `*${label}*`,
        link(webUrl, subjectHash('task', item.subjectId, item.projectId), item.title ?? 'Untitled'),
        ...(project ? [escapeSlack(project, 80)] : []),
      ].join(' · ');
    })
    .join('\n');
}
