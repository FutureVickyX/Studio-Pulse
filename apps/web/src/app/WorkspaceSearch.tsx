import { useEffect, useId, useRef, useState } from 'react';
import { Dialog, IconChart, IconNotes, IconProjects, IconSearch, IconTasks } from '@studio-pulse/ui';
import type { SavedView } from '../lib/analytics';
import { noteTitle } from '../lib/model';
import type { Route } from '../lib/router';
import { useNotes, useProjects, useTasks, useWorkspace } from './workspace';

interface SearchProps {
  pages: readonly { label: string; icon: typeof IconTasks; route: Route }[];
  reports: readonly SavedView[];
  openReport: (id: string) => void;
  onClose: () => void;
}

export function WorkspaceSearch({ pages, reports, openReport, onClose }: SearchProps) {
  const { nav } = useWorkspace();
  const projects = useProjects();
  const tasks = useTasks();
  const notes = useNotes();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const term = query.trim().toLocaleLowerCase();
  const matches = (label: string) => label.toLocaleLowerCase().includes(term);
  const results = [
    ...pages.filter((p) => matches(p.label)).map((p) => ({
      title: p.label, icon: p.icon, type: 'Page', open: () => nav.navigate(p.route),
    })),
    ...(projects.data ?? []).filter((p) => p.status !== 'archived' && matches(p.name)).map((p) => ({
      title: p.name, icon: IconProjects, type: 'Project', open: () => nav.navigate({ name: 'project', id: p.id }),
    })),
    ...(tasks.data ?? []).filter((t) => t.status !== 'archived' && matches(t.title)).map((t) => ({
      title: t.title, icon: IconTasks, type: 'Task', open: () => nav.openTask(t.id),
    })),
    ...(notes.data ?? []).filter((n) => !n.archived_at && matches(noteTitle(n))).map((n) => ({
      title: noteTitle(n), icon: IconNotes, type: 'Note', open: () => nav.navigate({ name: 'notes', id: n.id }),
    })),
    ...reports.filter((r) => matches(r.name)).map((r) => ({
      title: r.name, icon: IconChart, type: 'Report', open: () => openReport(r.id),
    })),
  ];
  const list = results.slice(0, 60);
  const active = Math.max(0, Math.min(index, list.length - 1));
  const pick = (i: number) => {
    const result = list[i];
    if (!result) return;
    onClose();
    result.open();
  };

  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    document.getElementById(id + '-' + active)?.scrollIntoView({ block: 'nearest' });
  }, [active, id, term]);

  return (
    <Dialog open title="Search workspace" onClose={onClose} size="md">
      <label className="web-search-box">
        <IconSearch size={18} />
        <input ref={input} type="search" role="combobox" aria-label="Search workspace" autoComplete="off"
          placeholder="Find a task, project, note, page or report"
          aria-expanded aria-controls={id} aria-activedescendant={list.length ? id + '-' + active : undefined}
          value={query} onChange={(event) => { setQuery(event.target.value); setIndex(0); }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || !list.length) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              setIndex((active + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length);
            } else if (event.key === 'Enter') {
              event.preventDefault();
              pick(active);
            }
          }} />
      </label>
      <div role="listbox" aria-label="Results" id={id} className="web-search-results">
        {list.map(({ icon: Icon, title, type }, i) => (
          <button type="button" role="option" id={id + '-' + i} key={i} tabIndex={-1}
            aria-selected={i === active} onClick={() => pick(i)}>
            <Icon size={17} /><span>{title}</span><small>{type}</small>
          </button>
        ))}
      </div>
      <p className="web-search-hint" role="status">
        {[tasks, projects, notes].some((q) => q.problem) ? 'Some results are unavailable.'
          : [tasks, projects, notes].some((q) => !q.data) ? 'Loading workspace…'
          : !list.length ? 'No matches. Try a different name.'
          : results.length > list.length ? 'Showing the first 60 results. Type more to narrow the list.'
          : '↑ ↓ to move · Enter to open · Esc to close'}
      </p>
    </Dialog>
  );
}
