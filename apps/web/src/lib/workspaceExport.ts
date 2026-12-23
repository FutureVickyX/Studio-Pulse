/**
 * Settings › Export: the workspace's rows as files, built in this tab. A CSV export is one file
 * per kind; a JSON export is one file with a list per kind. Ids keep the name they stand for next
 * to them. Pure: the page passes in the rows it already read, and shows the size of this text.
 */

import { createReportLabels, sessionRecords, SESSION_COLUMNS, toCsv, workspaceSlug } from './analytics';
import type { MySession } from './api';
import type { DownloadFile } from './download';
import type { Member, Note, Project, Task } from './model';

export const EXPORT_KINDS = ['projects', 'tasks', 'notes', 'time'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];
export type ExportFormat = 'csv' | 'json';

export interface ExportSource {
  readonly projects: readonly Project[];
  readonly tasks: readonly Task[];
  /** The signed-in user's own and the shared ones: what the database lets them read. */
  readonly notes: readonly Note[];
  /** Only the signed-in user's. Null until asked for. */
  readonly time: readonly MySession[] | null;
  readonly members: readonly Member[];
  /** People who left but still appear on rows. */
  readonly formerNames: ReadonlyMap<string, string>;
  readonly timeZone: string;
}

type Value = string | number | boolean | null;
type Row = Readonly<Record<string, Value>>;

/** Append-only, like the Analytics exports' columns. */
const COLUMNS: Readonly<Record<ExportKind, readonly string[]>> = {
  projects: [
    'id', 'name', 'description', 'status', 'lead_id', 'lead', 'start_date', 'due_date', 'created_by_id', 'created_by',
    'created_at', 'updated_at',
  ],
  tasks: [
    'id', 'title', 'description', 'status', 'priority', 'project_id', 'project', 'assignee_id', 'assignee', 'start_date', 'due_date',
    'estimated_minutes', 'completed_at', 'created_by_id', 'created_by', 'created_at', 'updated_at',
  ],
  notes: [
    'id', 'title', 'body', 'visibility', 'project_id', 'project', 'owner_id', 'owner', 'pinned', 'archived_at', 'created_at', 'updated_at',
  ],
  time: SESSION_COLUMNS,
};

/** Everyone the projects, tasks and notes name who isn't a member now. */
export function formerPeople({ projects, tasks, notes, members }: Pick<ExportSource, 'projects' | 'tasks' | 'notes' | 'members'>): string[] {
  const active = new Set(members.map((member) => member.userId));
  const ids = [
    ...projects.flatMap((project) => [project.lead_id, project.created_by]),
    ...tasks.flatMap((task) => [task.assignee_id, task.created_by]),
    ...notes.map((note) => note.owner_id),
  ];
  return [...new Set(ids)].filter((id): id is string => id !== null && !active.has(id));
}

function rowsOf(kind: ExportKind, source: ExportSource): readonly Row[] {
  const labels = createReportLabels(source);
  const person = (id: string | null) => (id === null ? null : labels.member(id).name);
  const project = (id: string | null) => (id === null ? null : labels.project(id, false).label);
  switch (kind) {
    case 'projects':
      return source.projects.map((row) => ({ ...row, lead: person(row.lead_id), created_by_id: row.created_by, created_by: person(row.created_by) }));
    case 'tasks':
      return source.tasks.map((row) => ({
        ...row, project: project(row.project_id), assignee: person(row.assignee_id), created_by_id: row.created_by, created_by: person(row.created_by),
      }));
    case 'notes':
      return source.notes.map((row) => ({ ...row, project: project(row.project_id), owner: person(row.owner_id) }));
    case 'time':
      return sessionRecords(source.time ?? [], labels, source.timeZone);
  }
}

/** One kind as it is written: a whole CSV file, or its part of the JSON file. */
export function exportText(kind: ExportKind, format: ExportFormat, source: ExportSource): string {
  const columns = COLUMNS[kind];
  const rows = rowsOf(kind, source);
  if (format === 'csv') {
    return toCsv(columns, rows.map((row) => columns.map((column) => {
      const value = row[column] ?? null;
      return typeof value === 'boolean' ? String(value) : value;
    })));
  }
  const lines = rows.map((row) => `    ${JSON.stringify(Object.fromEntries(columns.map((column) => [column, row[column] ?? null])))}`);
  return `,\n  "${kind}": ${lines.length ? `[\n${lines.join(',\n')}\n  ]` : '[]'}`;
}

export interface ExportMeta {
  readonly workspace: { readonly id: string; readonly name: string };
  /** ISO instant. */
  readonly generatedAt: string;
}

/** What opens and closes the JSON file. */
function jsonFrame({ workspace, generatedAt }: ExportMeta): readonly [string, string] {
  const about = { formatVersion: 1, workspace: { id: workspace.id, name: workspace.name }, generatedAt };
  return [`{\n  "export": ${JSON.stringify(about)}`, '\n}\n'];
}

/** The files to save, from the text of the chosen kinds. */
export function exportFiles(
  texts: ReadonlyMap<ExportKind, string>,
  format: ExportFormat,
  meta: ExportMeta & { /** 'YYYY-MM-DD', for the file names. */ readonly day: string },
): DownloadFile[] {
  const name = (what: string) => `studio-pulse_${workspaceSlug(meta.workspace.name)}_${what}_${meta.day}.${format}`;
  if (texts.size === 0) return [];
  if (format === 'csv') return [...texts].map(([kind, content]) => ({ fileName: name(kind), content, format }));
  const [open, close] = jsonFrame(meta);
  return [{ fileName: name('workspace'), content: `${open}${[...texts.values()].join('')}${close}`, format }];
}

/** Bytes the text takes in a file. */
export function byteSize(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** What a JSON export adds around its lists. */
export function jsonFrameSize(meta: ExportMeta): number {
  return byteSize(jsonFrame(meta).join(''));
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const [value, unit] = bytes < 1024 ** 2 ? [bytes / 1024, 'KB'] : [bytes / 1024 ** 2, 'MB'];
  return `${value.toLocaleString(undefined, { maximumFractionDigits: value < 100 ? 1 : 0 })} ${unit}`;
}
