/**
 * Data hooks for a project's operations (Phase 4A): its milestone and deliverable plans,
 * resource links, activity and client reports. Same cache as workspace.tsx: workspace-scoped
 * keys under `ws:<id>:ops:`, refreshed by `refreshTable` after our own writes and teammates'.
 */

import type { Json } from '@studio-pulse/database';

import * as ops from '../lib/projectOps';
import type {
  Deliverable,
  DeliverableItem,
  DeliverableTask,
  Milestone,
  MilestoneTask,
  ProjectActivity,
  ReportLink,
  ReportSummary,
  Resource,
} from '../lib/projectModel';
import { useQuery } from '../lib/store';
import type { QueryResult } from '../lib/store';
import { keys, useWorkspace } from './workspace';

export interface MilestonePlan {
  /** Archived ones included, in the planned order. */
  readonly milestones: Milestone[];
  readonly taskLinks: MilestoneTask[];
}

export interface DeliverablePlan {
  /** Archived ones included; open ones first. */
  readonly deliverables: Deliverable[];
  readonly taskLinks: DeliverableTask[];
  /** Checklist items of every deliverable, in order. */
  readonly items: DeliverableItem[];
}

/** One request per table, read together so the links always belong to the rows shown. */
export function useMilestonePlan(projectId: string): QueryResult<MilestonePlan> {
  const { client, workspace } = useWorkspace();
  return useQuery(keys.milestonePlan(workspace.id, projectId), async () => {
    const milestones = await ops.listMilestones(client, projectId);
    const taskLinks = await ops.listMilestoneTasks(
      client,
      milestones.map((m) => m.id),
    );
    return { milestones, taskLinks };
  });
}

export function useDeliverablePlan(projectId: string): QueryResult<DeliverablePlan> {
  const { client, workspace } = useWorkspace();
  return useQuery(keys.deliverablePlan(workspace.id, projectId), async () => {
    const deliverables = await ops.listDeliverables(client, projectId);
    const ids = deliverables.map((d) => d.id);
    const [taskLinks, items] = await Promise.all([ops.listDeliverableTasks(client, ids), ops.listDeliverableItems(client, ids)]);
    return { deliverables, taskLinks, items };
  });
}

export function useResources(projectId: string): QueryResult<Resource[]> {
  const { client, workspace } = useWorkspace();
  return useQuery(keys.resources(workspace.id, projectId), () => ops.listResources(client, projectId));
}

/** The newest `limit` events; a larger limit is another cache entry, so "Load more" keeps the shorter list on screen meanwhile. */
export function useProjectActivity(projectId: string, limit: number): QueryResult<ProjectActivity[]> {
  const { client, workspace } = useWorkspace();
  return useQuery(keys.activity(workspace.id, projectId, limit), () => ops.listActivity(client, projectId, limit));
}

/** The history of one deliverable (or milestone, or link): its events, oldest first. Refreshed with the activity. */
export function useSubjectActivity(projectId: string, subjectId: string | null): QueryResult<ProjectActivity[]> {
  const { client, workspace } = useWorkspace();
  return useQuery(subjectId ? keys.subjectActivity(workspace.id, projectId, subjectId) : null, () =>
    ops.listSubjectActivity(client, projectId, subjectId ?? ''),
  );
}

export function useReports(projectId: string): QueryResult<ReportSummary[]> {
  const { client, workspace } = useWorkspace();
  return useQuery(keys.reports(workspace.id, projectId), () => ops.listReports(client, projectId));
}

/** A published snapshot (immutable): `reportId: null` reads nothing. */
export function useReportSnapshot(reportId: string | null): QueryResult<Json> {
  const { client, workspace } = useWorkspace();
  return useQuery(reportId ? keys.report(workspace.id, reportId) : null, () => ops.getReportSnapshot(client, reportId ?? ''));
}

export function useReportLinks(reportId: string | null): QueryResult<ReportLink[]> {
  const { client, workspace } = useWorkspace();
  return useQuery(reportId ? keys.reportLinks(workspace.id, reportId) : null, () => ops.listReportLinks(client, reportId ?? ''));
}
