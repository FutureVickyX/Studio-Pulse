import { useMemo, useState } from 'react';
import { Banner, Button, Checkbox, IconDownload, SegmentedControl, Separator, Skeleton, SplitPanel } from '@studio-pulse/ui';

import { useFormerNames, useNotes, useProjects, useTasks, useWorkspace } from '../../app/workspace';
import { ProblemBanner } from '../../components/common';
import { notifySuccess } from '../../components/notices';
import { MIN_REPORT_DAY } from '../../lib/analytics';
import { listAllMySessions, MY_SESSIONS_EXPORT_MAX } from '../../lib/api';
import { downloadFile } from '../../lib/download';
import { TIME_ZONE, todayKey } from '../../lib/format';
import type { Note } from '../../lib/model';
import { invalidate, useQuery } from '../../lib/store';
import {
  byteSize, EXPORT_KINDS, exportFiles, exportText, formatSize, formerPeople, jsonFrameSize,
} from '../../lib/workspaceExport';
import type { ExportFormat, ExportKind, ExportSource } from '../../lib/workspaceExport';

const LABEL: Readonly<Record<ExportKind, string>> = {
  projects: 'Projects', tasks: 'Tasks', notes: 'Notes you can see', time: 'Your tracked time',
};
const NO_NAMES: ReadonlyMap<string, string> = new Map();

const count = (value: number, one: string) => `${value.toLocaleString()} ${one}${value === 1 ? '' : 's'}`;

type Reading = 'waiting' | 'loading' | 'failed';

/** How many rows there are, in words. Without a count, how far reading them is. */
export function describeKind(kind: ExportKind, rows: number | undefined, reading: Reading = 'loading', privateNotes = 0): string {
  if (rows === undefined) {
    if (reading === 'waiting') return 'Only your own. Loaded when you choose it.';
    return reading === 'failed' ? 'Not loaded' : `Loading ${kind === 'time' ? 'your time' : kind}…`;
  }
  if (kind === 'time') return rows ? `${count(rows, 'session')}, only your own` : 'You have no time in this workspace';
  if (rows === 0) return `No ${kind} yet`;
  return `${count(rows, kind.slice(0, -1))}${privateNotes ? `, ${privateNotes.toLocaleString()} private to you` : ''}`;
}

export function ExportSettings() {
  const { client, user, workspace, members } = useWorkspace();
  const projects = useProjects();
  const tasks = useTasks();
  const notes = useNotes();
  const [format, setFormat] = useState<ExportFormat>('csv');
  const [chosen, setChosen] = useState<ReadonlySet<ExportKind>>(() => new Set(['projects', 'tasks', 'notes']));
  const [failed, setFailed] = useState(false);

  const timeKey = `ws:${workspace.id}:time:export`;
  const time = useQuery(chosen.has('time') ? timeKey : null, () => listAllMySessions(client, {
    workspaceId: workspace.id, userId: user.id, startIso: `${MIN_REPORT_DAY}T00:00:00Z`, endIso: new Date().toISOString(),
  }, MY_SESSIONS_EXPORT_MAX));

  const lists = useMemo(
    // An empty member list has not loaded: it always holds the signed-in user.
    () => (projects.data && tasks.data && notes.data && members.length
      ? { projects: projects.data, tasks: tasks.data, notes: notes.data, members } : null),
    [projects.data, tasks.data, notes.data, members],
  );
  const former = useMemo(() => (lists ? formerPeople(lists) : []), [lists]);
  const formerNames = useFormerNames(former);
  const named = former.length === 0 || formerNames.data !== undefined || formerNames.problem !== null;

  const source = useMemo<ExportSource | null>(
    () => (lists && named
      ? { ...lists, time: time.data?.sessions ?? null, formerNames: formerNames.data ?? NO_NAMES, timeZone: TIME_ZONE } : null),
    [lists, named, time.data, formerNames.data],
  );
  const queries = { projects, tasks, notes, time };
  const rows = (kind: ExportKind) => (kind === 'time' ? time.data?.sessions : queries[kind].data)?.length;
  const reading = (kind: ExportKind): Reading => (kind === 'time' && !chosen.has(kind) ? 'waiting' : queries[kind].problem ? 'failed' : 'loading');
  // Built here, so the sizes are those of the files themselves.
  const texts = useMemo(
    () => new Map(source ? EXPORT_KINDS.filter((kind) => source[kind]?.length).map((kind) => [kind, exportText(kind, format, source)] as const) : []),
    [source, format],
  );
  const sizes = useMemo(() => new Map([...texts].map(([kind, text]) => [kind, byteSize(text)] as const)), [texts]);

  const picked = EXPORT_KINDS.filter((kind) => chosen.has(kind) && rows(kind) !== 0);
  const loading = picked.some((kind) => !texts.has(kind)) || (chosen.has('time') && !time.data && time.loading);
  const meta = { workspace, generatedAt: new Date().toISOString() };
  const frame = format === 'json' && picked.length > 0 ? jsonFrameSize(meta) : 0;
  const total = picked.reduce((sum, kind) => sum + (sizes.get(kind) ?? 0), frame);
  const broken = [projects, tasks, notes].filter((query) => query.problem && !query.data);
  const [firstBroken] = broken;

  function choose(kind: ExportKind, on: boolean) {
    // Sessions uploaded since it was last read belong in the file too.
    if (kind === 'time' && on) invalidate(timeKey);
    setChosen((current) => new Set(EXPORT_KINDS.filter((other) => (other === kind ? on : current.has(other)))));
  }

  function save() {
    setFailed(false);
    try {
      const files = exportFiles(new Map([...texts].filter(([kind]) => picked.includes(kind))), format, { ...meta, day: todayKey() });
      files.forEach((file) => downloadFile(file));
      notifySuccess(files.length === 1 ? 'Saving 1 file.' : `Saving ${files.length} files.`);
    } catch {
      setFailed(true);
    }
  }

  return (
    <SplitPanel
      aria-label="Export workspace data"
      className="web-export"
      side={
        <>
          <div className="web-export__format">
            <h3>Format</h3>
            <SegmentedControl<ExportFormat> aria-label="Format" value={format} onChange={setFormat}
              options={[{ value: 'csv', label: 'CSV' }, { value: 'json', label: 'JSON' }]} />
            <p className="sp-muted">
              {format === 'csv' ? 'One file for each kind, for spreadsheets. Your browser may ask before saving several.' : 'One file with a list for each kind.'}
            </p>
          </div>
          <Separator />
          {picked.length ? (
            <>
              <dl className="web-export__sizes">
                {picked.map((kind) => <Size key={kind} label={LABEL[kind]} bytes={sizes.get(kind)} failed={reading(kind) === 'failed'} />)}
                {frame ? <Size label="About the export" bytes={frame} /> : null}
              </dl>
              <Separator />
              <dl className="web-export__sizes web-export__total"><Size label="Total" bytes={loading ? undefined : total} failed={picked.some((kind) => reading(kind) === 'failed')} /></dl>
            </>
          ) : <p className="sp-muted">Nothing chosen yet.</p>}
        </>
      }
      footer={
        <>
          <p className="sp-muted">Saved to this computer. Nothing is emailed or uploaded.</p>
          <Button variant="primary" icon={<IconDownload size={16} />} disabled={!picked.length || loading} onClick={save}>Export</Button>
        </>
      }
    >
      <header>
        <h2 className="sp-card__title">Export workspace data</h2>
        <p className="sp-muted">{workspace.name}</p>
      </header>
      {firstBroken?.problem ? (
        <ProblemBanner problem={firstBroken.problem} title="Couldn’t load everything to export"
          onRetry={() => broken.forEach((query) => void query.reload())} />
      ) : null}
      <ul className="web-export__kinds" aria-label="What to export">
        {EXPORT_KINDS.map((kind) => (
          <li key={kind}>
            <Checkbox label={LABEL[kind]}
              description={describeKind(kind, rows(kind), reading(kind), kind === 'notes' ? privateCount(notes.data) : 0)}
              checked={picked.includes(kind)} disabled={rows(kind) === 0} onChange={(on) => choose(kind, on)} />
            {sizes.has(kind) ? <span className="web-export__size sp-num">{formatSize(sizes.get(kind) ?? 0)}</span> : null}
          </li>
        ))}
      </ul>
      {time.problem ? <ProblemBanner problem={time.problem} title="Couldn’t load your time" onRetry={() => void time.reload()} /> : null}
      {time.data?.truncated ? (
        <Banner tone="warning" compact>Only your latest {MY_SESSIONS_EXPORT_MAX.toLocaleString()} sessions are included.</Banner>
      ) : null}
      {failed ? <Banner tone="danger" compact>Your browser couldn’t save the files. Try again, or try another browser.</Banner> : null}
    </SplitPanel>
  );
}

function privateCount(notes: readonly Note[] = []): number {
  return notes.filter((note) => note.visibility === 'private').length;
}

function Size({ label, bytes, failed = false }: { label: string; bytes: number | undefined; failed?: boolean }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className="sp-num">{bytes !== undefined ? formatSize(bytes) : failed ? 'Not loaded' : <Skeleton width={48} />}</dd>
    </div>
  );
}
