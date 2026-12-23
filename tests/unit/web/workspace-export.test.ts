import { describe, expect, it } from 'vitest';

import type { MySession } from '../../../apps/web/src/lib/api';
import type { Note, Project, Task } from '../../../apps/web/src/lib/model';
import {
  byteSize, EXPORT_KINDS, exportFiles, exportText, formatSize, formerPeople, jsonFrameSize,
} from '../../../apps/web/src/lib/workspaceExport';
import type { ExportFormat, ExportKind, ExportSource } from '../../../apps/web/src/lib/workspaceExport';

const AT = '2026-12-01T09:00:00+00:00';
const project = {
  id: 'p1', workspace_id: 'ws', name: 'Aurora, "phase two"', description: 'Line one\nLine two', status: 'archived', lead_id: 'ana',
  created_by: 'gone', start_date: null, due_date: '2026-12-24', created_at: AT, updated_at: AT, version: 3,
} as Project;
const task = {
  id: 't1', workspace_id: 'ws', project_id: 'p1', title: '=HYPERLINK("http://x")', description: '', status: 'todo', priority: 'high',
  assignee_id: null, created_by: 'left', due_date: null, start_date: null, estimated_minutes: 90, completed_at: null,
  created_at: AT, updated_at: AT, version: 1,
} as Task;
const note = {
  id: 'n1', workspace_id: 'ws', owner_id: 'ana', project_id: null, title: 'Café', body: '# Größe', visibility: 'private', pinned: true,
  archived_at: null, created_at: AT, updated_at: AT, version: 1,
} as Note;
const session = {
  id: 's1', started_at: '2026-12-01T09:00:00Z', ended_at: '2026-12-01T10:30:00Z', application_id: 'figma', application_name: 'Figma',
  kind: 'active', active_ms: 5_400_000, idle_ms: 0, project_id: 'p1', task_id: null,
} as MySession;

const source: ExportSource = {
  projects: [project], tasks: [task], notes: [note], time: [session],
  members: [{ userId: 'ana', displayName: 'Ana Ortiz', role: 'owner' }],
  formerNames: new Map([['left', 'Lee Park']]), timeZone: 'UTC',
};
const meta = { workspace: { id: 'ws', name: 'Northwind & Söns' }, generatedAt: '2026-12-22T10:00:00.000Z', day: '2026-12-22' };
const texts = (kinds: readonly ExportKind[], format: ExportFormat) => new Map(kinds.map((kind) => [kind, exportText(kind, format, source)]));

describe('Workspace export', () => {
  it('writes one CSV file per kind, named after the workspace and the day', () => {
    expect(exportFiles(texts(['projects', 'notes'], 'csv'), 'csv', meta).map((file) => [file.fileName, file.format])).toEqual([
      ['studio-pulse_northwind-sons_projects_2026-12-22.csv', 'csv'],
      ['studio-pulse_northwind-sons_notes_2026-12-22.csv', 'csv'],
    ]);
  });

  it('puts names next to ids, and says who has left', () => {
    expect(exportText('projects', 'csv', source)).toBe(
      '\uFEFFid,name,description,status,lead_id,lead,start_date,due_date,created_by_id,created_by,created_at,updated_at\r\n' +
      `p1,"Aurora, ""phase two""","Line one\nLine two",archived,ana,Ana Ortiz,,2026-12-24,gone,Former member,${AT},${AT}\r\n`,
    );
    expect(exportText('notes', 'csv', source)).toContain('n1,Café,# Größe,private,,,ana,Ana Ortiz,true,,');
    const [row] = JSON.parse(`{"x":0${exportText('tasks', 'json', source)}}`).tasks;
    expect(row).toMatchObject({
      project_id: 'p1', project: 'Aurora, "phase two" (archived)', assignee_id: null, assignee: null,
      created_by_id: 'left', created_by: 'Lee Park (former member)', estimated_minutes: 90,
    });
  });

  it('keeps a spreadsheet from running text as a formula, and leaves JSON text alone', () => {
    expect(exportText('tasks', 'csv', source)).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(exportText('tasks', 'json', source)).toContain('"title":"=HYPERLINK(\\"http://x\\")"');
  });

  it('writes one JSON file with a list for each chosen kind', () => {
    const files = exportFiles(texts(EXPORT_KINDS, 'json'), 'json', meta);
    expect(files.map((file) => file.fileName)).toEqual(['studio-pulse_northwind-sons_workspace_2026-12-22.json']);
    const parsed = JSON.parse(files[0]?.content ?? '');
    expect(Object.keys(parsed)).toEqual(['export', 'projects', 'tasks', 'notes', 'time']);
    expect(parsed.export).toEqual({ formatVersion: 1, workspace: meta.workspace, generatedAt: meta.generatedAt });
    expect(parsed.notes[0].body).toBe('# Größe');
    expect(parsed.time[0]).toMatchObject({ application: 'Figma', active_seconds: 5400, project: 'Aurora, "phase two" (archived)' });
    const some = JSON.parse(exportFiles(texts(['notes'], 'json'), 'json', meta)[0]?.content ?? '');
    expect(Object.keys(some)).toEqual(['export', 'notes']);
  });

  it.each(['csv', 'json'] as const)('gives %s sizes that add up to what is saved', (format) => {
    const chosen = texts(EXPORT_KINDS, format);
    const saved = exportFiles(chosen, format, meta).reduce((sum, file) => sum + new Blob([file.content]).size, 0);
    const shown = [...chosen.values()].reduce((sum, text) => sum + byteSize(text), format === 'json' ? jsonFrameSize(meta) : 0);
    expect(shown).toBe(saved);
  });

  it('handles nothing chosen and lists with nothing in them', () => {
    expect(exportFiles(new Map(), 'json', meta)).toEqual([]);
    const empty = { ...source, projects: [], time: null };
    expect(exportText('projects', 'csv', empty)).toMatch(/^\uFEFFid,name.*\r\n$/);
    expect(exportText('time', 'json', empty)).toBe(',\n  "time": []');
  });

  it('looks up only people who are not members now, once each', () => {
    expect(formerPeople(source)).toEqual(['gone', 'left']);
  });

  it.each([[0, '0 B'], [1023, '1023 B'], [1536, '1.5 KB'], [204_800, '200 KB'], [5_242_880, '5 MB']])('shows %i bytes as %s', (bytes, text) => {
    expect(formatSize(bytes)).toBe(text);
  });
});
