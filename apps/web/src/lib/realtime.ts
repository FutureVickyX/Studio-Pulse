/**
 * Teammates' changes arrive through Supabase Realtime (postgres_changes). INSERT and UPDATE
 * events are checked against each subscriber's RLS and filtered to this workspace, so a private
 * note's contents only ever reach its owner. DELETE events can be neither: Supabase sends every
 * subscriber the primary key (only the key) of every deleted row, so a delete refetches only when
 * it names a row this workspace's cache holds. Each change marks the matching cached queries
 * stale; the ones on screen refetch. When the tab comes back to the foreground, or the
 * connection returns, everything for the workspace is refetched, so a missed event costs at most
 * one refresh.
 *
 * Share links (`project_report_links`) are not published: their rows carry token hashes. A link
 * created or revoked elsewhere shows after the next refresh (and its activity row arrives live).
 */

import type { StudioPulseClient } from '@studio-pulse/database';

import { holdsRow } from './store';

export type WatchedTable =
  | 'projects'
  | 'tasks'
  | 'task_subtasks'
  | 'task_comments'
  | 'notes'
  | 'project_milestones'
  | 'project_milestone_tasks'
  | 'project_deliverables'
  | 'project_deliverable_tasks'
  | 'project_deliverable_items'
  | 'project_resources'
  | 'project_activity'
  | 'project_reports';

export const WATCHED_TABLES: readonly WatchedTable[] = [
  'projects',
  'tasks',
  'task_subtasks',
  'task_comments',
  'notes',
  'project_milestones',
  'project_milestone_tasks',
  'project_deliverables',
  'project_deliverable_tasks',
  'project_deliverable_items',
  'project_resources',
  'project_activity',
  'project_reports',
];

/**
 * The cached row a deleted row's primary key points at: its own id, or for a task link (whose key
 * is `(milestone_id, task_id)` or `(deliverable_id, task_id)`) the milestone or deliverable it
 * belonged to, which the cached plan holds.
 */
export function deletedRowId(old: unknown): string | null {
  if (typeof old !== 'object' || old === null) return null;
  const row = old as { id?: unknown; milestone_id?: unknown; deliverable_id?: unknown };
  for (const value of [row.id, row.milestone_id, row.deliverable_id]) if (typeof value === 'string') return value;
  return null;
}

export type ConnectionState = 'Live' | 'Connecting' | 'Offline';

export function watchWorkspace(
  client: StudioPulseClient,
  workspaceId: string,
  onChange: (table: WatchedTable | 'all') => void,
  onConnection?: (status: ConnectionState) => void,
): () => void {
  let channel = client.channel(`workspace:${workspaceId}`);
  for (const table of WATCHED_TABLES) {
    // INSERT/UPDATE can be filtered by workspace; DELETE events carry only the primary key, from
    // any workspace, so they count only for rows we hold.
    channel = channel
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table, filter: `workspace_id=eq.${workspaceId}` }, () =>
        onChange(table),
      )
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table, filter: `workspace_id=eq.${workspaceId}` }, () =>
        onChange(table),
      )
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table }, (payload) => {
        const id = deletedRowId(payload.old);
        if (id !== null && holdsRow(`ws:${workspaceId}:`, id)) onChange(table);
      });
  }
  let wasSubscribed = false;
  let disposed = false;
  channel.subscribe((status) => {
    if (disposed) return;
    onConnection?.(!navigator.onLine ? 'Offline' : status === 'SUBSCRIBED' ? 'Live' : 'Connecting');
    if (status === 'SUBSCRIBED') {
      // A reconnect may have missed events: refresh once.
      if (wasSubscribed) onChange('all');
      wasSubscribed = true;
    }
  });

  const onVisible = () => {
    if (document.visibilityState === 'visible') onChange('all');
  };
  const onOffline = () => onConnection?.('Offline');
  window.addEventListener('offline', onOffline);
  const onOnline = () => {
    onConnection?.(channel.state === 'joined' ? 'Live' : 'Connecting');
    onChange('all');
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('online', onOnline);

  return () => {
    disposed = true;
    window.removeEventListener('offline', onOffline);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('online', onOnline);
    void client.removeChannel(channel);
  };
}
