/** Pieces the project tabs share: the tab bar, access rules, safe links, progress and task pickers. */

import { useId } from 'react';
import type { MouseEvent, ReactNode, Ref } from 'react';
import { Badge, Checkbox, IconExternal } from '@studio-pulse/ui';

import type { Problem } from '../../lib/errors';
import { canEditProject, isOpenTask, sortTasks } from '../../lib/model';
import type { Project, Task } from '../../lib/model';
import {
  DELIVERABLE_STATUS_LABEL,
  DELIVERABLE_STATUS_TONE,
  MILESTONE_STATUS_LABEL,
  MILESTONE_STATUS_TONE,
  normalizeUrl,
  urlHost,
} from '../../lib/projectModel';
import type { DeliverableStatus, MilestoneStatus, Progress } from '../../lib/projectModel';
import { PROJECT_TABS, PROJECT_TAB_LABEL, formatRoute } from '../../lib/router';
import type { ProjectTab, Route } from '../../lib/router';
import { LoadingRows, ProblemBanner } from '../../components/common';
import { useWorkspace } from '../../app/workspace';

export function tabRoute(projectId: string, tab: ProjectTab): Route {
  return tab === 'overview' ? { name: 'project', id: projectId } : { name: 'project', id: projectId, tab };
}

/** Navigate inside the app on a plain click; a modified click (new tab, new window) follows the link. */
export function followLink(event: MouseEvent<HTMLAnchorElement>, go: () => void): void {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  go();
}

/** The project's sections, as links (each tab has its own address). */
export function ProjectTabs({ projectId, tab, ref }: { projectId: string; tab: ProjectTab; ref?: Ref<HTMLElement> }) {
  const { nav } = useWorkspace();
  return (
    <nav ref={ref} className="web-tabs" aria-label="Project sections">
      <ul>
        {PROJECT_TABS.map((item) => {
          const route = tabRoute(projectId, item);
          return (
            <li key={item}>
              <a
                className="web-tabs__item"
                href={formatRoute(route)}
                aria-current={item === tab ? 'page' : undefined}
                onClick={(event) => followLink(event, () => nav.navigate(route))}
              >
                {PROJECT_TAB_LABEL[item]}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** A link to another tab of the same project, in running text or a card's actions. */
export function TabLink({ projectId, tab, children }: { projectId: string; tab: ProjectTab; children: ReactNode }) {
  const { nav } = useWorkspace();
  const route = tabRoute(projectId, tab);
  return (
    <a className="web-link" href={formatRoute(route)} onClick={(event) => followLink(event, () => nav.navigate(route))}>
      {children}
    </a>
  );
}

export interface ProjectAccess {
  /** An owner or admin, or the project's lead: plans milestones, deliverables and reports. */
  readonly editor: boolean;
  /** Archived projects are read-only (the database refuses changes with 22023). */
  readonly archived: boolean;
  /** `editor` and not archived. */
  readonly canPlan: boolean;
}

export function useProjectAccess(project: Project): ProjectAccess {
  const { workspace, user } = useWorkspace();
  const editor = canEditProject(project, workspace.role, user.id);
  const archived = project.status === 'archived';
  return { editor, archived, canPlan: editor && !archived };
}

/** The address to open, only when it is still a safe web link (checked again on every render). */
export function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  const check = normalizeUrl(url);
  return check.ok && check.url === url ? url : null;
}

/**
 * An external link: opened in a new tab without a referrer or a handle back to this page. Its
 * host is the only "preview"; nothing is fetched from it. A stored value that is no longer a safe
 * web link is shown as text.
 */
export function ExternalLink({ url, children, className }: { url: string; children?: ReactNode; className?: string }) {
  const href = safeHref(url);
  const label = children ?? urlHost(url) ?? url;
  if (!href) return <span className={className}>{label}</span>;
  return (
    <a className={className ?? 'web-external'} href={href} target="_blank" rel="noopener noreferrer">
      {label}
      <IconExternal size={12} />
      <span className="sp-visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}

export function MilestoneStatusBadge({ status }: { status: MilestoneStatus }) {
  return <Badge tone={MILESTONE_STATUS_TONE[status]}>{MILESTONE_STATUS_LABEL[status]}</Badge>;
}

export function DeliverableStatusBadge({ status }: { status: DeliverableStatus }) {
  return <Badge tone={DELIVERABLE_STATUS_TONE[status]}>{DELIVERABLE_STATUS_LABEL[status]}</Badge>;
}

export function ProgressBar({ progress, label }: { progress: Progress; label: string }) {
  if (progress.total === 0) return null;
  return (
    <div className="web-progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
      <span className="web-progress__bar" style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} />
    </div>
  );
}

/**
 * Choose tasks of the project to link: open ones first, finished ones after; archived tasks are
 * offered only when already linked. Linking never changes the task. Until the task list arrives
 * nothing is offered (and nothing can change), so "no tasks" is never said of a list not loaded.
 */
export function TaskPicker({
  tasks,
  problem,
  onRetry,
  projectId,
  value,
  onChange,
  disabled,
}: {
  /** The workspace's tasks: undefined until they load. */
  tasks: readonly Task[] | undefined;
  problem: Problem | null;
  onRetry: () => void;
  projectId: string;
  value: readonly string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  const hintId = useId();
  const banner = problem ? <ProblemBanner problem={problem} onRetry={onRetry} title="Couldn’t load the tasks" /> : null;
  if (tasks === undefined) return banner ?? <LoadingRows rows={2} label="Loading tasks" />;
  const selected = new Set(value);
  const offered = sortTasks(tasks.filter((t) => t.project_id === projectId && (t.status !== 'archived' || selected.has(t.id))));
  const open = offered.filter(isOpenTask);
  const finished = offered.filter((t) => !isOpenTask(t));
  if (offered.length === 0) {
    return (
      <>
        {banner}
        <p className="web-muted">This project has no tasks to link yet.</p>
      </>
    );
  }
  const toggle = (id: string, next: boolean) => onChange(next ? [...value, id] : value.filter((v) => v !== id));
  // Counted from what is offered: a ticked task moved to another project meanwhile is not shown,
  // and a save never links it (the database refuses it).
  const ticked = offered.filter((t) => selected.has(t.id)).length;
  const gone = selected.size - ticked;
  return (
    <div className="web-task-picker" role="group" aria-describedby={hintId}>
      {banner}
      <p className="sp-field__hint" id={hintId}>
        {`${ticked} linked. Linked tasks count towards progress when done.${gone > 0 ? ` ${gone === 1 ? 'One ticked task is' : `${gone} ticked tasks are`} no longer in this project.` : ''}`}
      </p>
      <ul className="web-checklist">
        {[...open, ...finished].map((task) => (
          <li key={task.id} className="web-checklist__item">
            <Checkbox
              checked={selected.has(task.id)}
              disabled={disabled}
              onChange={(next) => toggle(task.id, next)}
              label={<span className={isOpenTask(task) ? undefined : 'web-done'}>{task.title}</span>}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A short sentence for a refused write on an archived project, shown instead of the action. */
export const ARCHIVED_HINT = 'This project is archived. Restore it to make changes.';
