import { readAutomationPreferences } from '@studio-pulse/database';
import type { AutomationPreferences, Json, StudioPulseClient, Tables } from '@studio-pulse/database';
import type { AutomationDigest } from '../../../../server/automation/digest';
import { ProblemError, toProblem } from './errors';
import { formatDay, formatDuration } from './format';

export type Notification = Tables<'notifications'>;
export type WorkspaceAutomation = Pick<Tables<'workspace_automation_settings'>,'enabled'|'events_enabled'|'reminders_enabled'|'digests_enabled'>;
export const WORKSPACE_AUTOMATION_DEFAULTS: WorkspaceAutomation = {enabled:true,events_enabled:true,reminders_enabled:true,digests_enabled:true};
/** The only columns members may write (column-level grants); sending any other key fails the whole PATCH with 42501. */
const WORKSPACE_AUTOMATION_COLUMNS='enabled,events_enabled,reminders_enabled,digests_enabled';
function workspaceAutomationBody(value:WorkspaceAutomation):WorkspaceAutomation {
  return {enabled:value.enabled,events_enabled:value.events_enabled,reminders_enabled:value.reminders_enabled,digests_enabled:value.digests_enabled};
}
/** PostgREST's timestamptz text (microseconds kept). Re-serialising through Date would truncate to milliseconds. */
const CURSOR_TIMESTAMP=/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;
export const NOTICE_LABELS: Record<Notification['kind'],string> = {
  assigned:'Task assigned',review:'Ready for review',completed:'Task completed',due_soon:'Due soon',due_today:'Due today',
  overdue:'Overdue task',awaiting_review:'Awaiting review',inactive:'Needs attention',daily:'Daily summary',weekly:'Weekly summary',
};

type NoticeKind = Notification['kind'];
/** The panel's tabs and the kinds each one lists. */
export const NOTICE_TABS = {
  all: { label: 'All', kinds: null },
  deadlines: { label: 'Deadlines', kinds: ['due_soon', 'due_today', 'overdue'] },
  updates: { label: 'Updates', kinds: ['assigned', 'review', 'completed', 'awaiting_review', 'inactive'] },
  summaries: { label: 'Summaries', kinds: ['daily', 'weekly'] },
} as const satisfies Record<string, { label: string; kinds: readonly NoticeKind[] | null }>;
export type NoticeTab = keyof typeof NOTICE_TABS;

export interface NoticePage { items: Notification[]; hasMore: boolean }
export interface NoticeFeed extends NoticePage {
  /** Every unread notice, on this page or not. */
  unread: number;
  unreadByKind: Partial<Record<NoticeKind, number>>;
}

export function unreadIn(feed: NoticeFeed | undefined, tab: NoticeTab): number {
  const kinds: readonly NoticeKind[] | null = NOTICE_TABS[tab].kinds;
  if (!feed || !kinds) return feed?.unread ?? 0;
  return kinds.reduce((sum, kind) => sum + (feed.unreadByKind[kind] ?? 0), 0);
}

/** Whether a tab lists this notice. */
export function noticeIn(item: Pick<Notification, 'kind'>, tab: NoticeTab): boolean {
  const kinds: readonly NoticeKind[] | null = NOTICE_TABS[tab].kinds;
  return !kinds || kinds.includes(item.kind);
}

/** What a tab can show before its own page arrives; undefined when the feed can't tell. */
export function noticePreview(feed: NoticePage | undefined, tab: NoticeTab): NoticePage | undefined {
  if (!feed || !NOTICE_TABS[tab].kinds) return feed;
  const items = feed.items.filter((item) => noticeIn(item, tab));
  return items.length > 0 || !feed.hasMore ? { items, hasMore: false } : undefined;
}

/** A summary this version can read. */
export function noticeDigest(item: Notification): AutomationDigest | null {
  const raw = notificationData(item);
  return raw.formatVersion === 1 && raw.time && Array.isArray(raw.applications) && Array.isArray(raw.projects)
    ? raw as unknown as AutomationDigest : null;
}

/** The day a summary covers, or its first and last. */
export function digestDays({ fromDay, toDay }: Pick<AutomationDigest, 'fromDay' | 'toDay'>): string {
  return [...new Set([fromDay, toDay])].map((day) => formatDay(day)).join(' – ');
}

/** The line under a notice's title: its project, or what a summary covers. */
export function noticeDetail(item: Notification): string | null {
  if (item.kind !== 'daily' && item.kind !== 'weekly') {
    const { projectName } = notificationData(item);
    return typeof projectName === 'string' ? projectName : null;
  }
  const digest = noticeDigest(item);
  if (!digest) return null;
  return `${digestDays(digest)} · ${formatDuration(digest.time.activeMs)} active`;
}
function fail(error: unknown): never {
  const code=(error as {code?:string}|null)?.code;
  if(code==='PGRST205'||code==='42P01'||code==='PGRST202')throw new ProblemError({kind:'blocked',message:'Notifications need the latest database migrations. Ask the workspace administrator to deploy Phase 3B.'});
  throw new ProblemError(toProblem(error));
}

export async function notificationPage(client: StudioPulseClient, workspace: string, user: string, before?: Pick<Notification,'created_at'|'id'>, tab: NoticeTab='all'): Promise<NoticePage> {
  let query=client.from('notifications').select('*').eq('workspace_id',workspace).eq('recipient_id',user)
    .order('created_at',{ascending:false}).order('id',{ascending:false}).limit(51);
  const {kinds}=NOTICE_TABS[tab];
  if(kinds)query=query.in('kind',kinds);
  if(before){
    // Sent verbatim: the format check excludes quotes, commas and parentheses, so the value is safe in the quoted or() filter.
    const date=before.created_at;
    if(!CURSOR_TIMESTAMP.test(date)||!/^[0-9a-f-]{36}$/i.test(before.id))throw new Error('Invalid notification cursor');
    query=query.or(`created_at.lt."${date}",and(created_at.eq."${date}",id.lt.${before.id})`);
  }
  const {data,error}=await query;
  if(error)fail(error);
  return {items:(data??[]).slice(0,50),hasMore:(data?.length??0)>50};
}
export async function notificationFeed(client: StudioPulseClient, workspace: string, user: string): Promise<NoticeFeed> {
  const [page,unread]=await Promise.all([
    notificationPage(client,workspace,user),
    // The total is exact; the kinds come from the rows, of which the server sends at most the newest 1,000.
    client.from('notifications').select('kind',{count:'exact'}).eq('workspace_id',workspace).eq('recipient_id',user).is('read_at',null)
      .order('created_at',{ascending:false}).limit(1000),
  ]);
  if(unread.error)fail(unread.error);
  const unreadByKind:NoticeFeed['unreadByKind']={};
  for(const {kind} of unread.data??[])unreadByKind[kind]=(unreadByKind[kind]??0)+1;
  return {...page,unread:unread.count??0,unreadByKind};
}
export async function markNotificationRead(client: StudioPulseClient,workspace:string,user:string,id:string,read:boolean) {
  const result=await client.from('notifications').update({read_at:read?new Date().toISOString():null})
    .eq('workspace_id',workspace).eq('recipient_id',user).eq('id',id).select('id').maybeSingle();
  if(result.error)fail(result.error);
  if(!result.data)fail({code:'42501'});
  return true;
}
export async function markAllNotificationsRead(client:StudioPulseClient,workspace:string,user:string,tab:NoticeTab='all') {
  let query=client.from('notifications').update({read_at:new Date().toISOString()})
    .eq('workspace_id',workspace).eq('recipient_id',user).is('read_at',null);
  const {kinds}=NOTICE_TABS[tab];
  if(kinds)query=query.in('kind',kinds);
  const result=await query;
  if(result.error)fail(result.error);
  return true;
}
export async function automationPreferences(client:StudioPulseClient,workspace:string,user:string) {
  const result=await client.from('notification_preferences').select('config').eq('workspace_id',workspace).eq('user_id',user).maybeSingle();
  if(result.error)fail(result.error);
  return readAutomationPreferences(result.data?.config??{});
}
export async function saveAutomationPreferences(client:StudioPulseClient,workspace:string,user:string,config:AutomationPreferences) {
  const validated=readAutomationPreferences(config);
  const update=()=>client.from('notification_preferences').update({config:validated}).eq('workspace_id',workspace).eq('user_id',user).select('config').maybeSingle();
  let result=await update();
  if(result.error)fail(result.error);
  if(!result.data){
    result=await client.from('notification_preferences').insert({workspace_id:workspace,user_id:user,config:validated}).select('config').single();
    if(result.error?.code==='23505')result=await update();
    if(result.error)fail(result.error);
  }
  if(!result.data)fail({code:'42501'});
  return readAutomationPreferences(result.data.config);
}
export async function workspaceAutomation(client:StudioPulseClient,workspace:string):Promise<WorkspaceAutomation> {
  const result=await client.from('workspace_automation_settings').select(WORKSPACE_AUTOMATION_COLUMNS).eq('workspace_id',workspace).maybeSingle();
  if(result.error)fail(result.error);
  return result.data?workspaceAutomationBody(result.data):WORKSPACE_AUTOMATION_DEFAULTS;
}
export async function saveWorkspaceAutomation(client:StudioPulseClient,workspace:string,value:WorkspaceAutomation) {
  const body=workspaceAutomationBody(value);
  const update=()=>client.from('workspace_automation_settings').update(body).eq('workspace_id',workspace).select(WORKSPACE_AUTOMATION_COLUMNS).maybeSingle();
  let result=await update();
  if(result.error)fail(result.error);
  if(!result.data){
    result=await client.from('workspace_automation_settings').insert({...body,workspace_id:workspace}).select(WORKSPACE_AUTOMATION_COLUMNS).single();
    if(result.error?.code==='23505')result=await update();
    if(result.error)fail(result.error);
  }
  if(!result.data)fail({code:'42501'});
  return workspaceAutomationBody(result.data);
}
/** From migration 14: created_at is day-level, run_after and completed_at are null, and preference skips read as completed. */
export interface AutomationOutcome {id:string;kind:string;state:string;attempts:number;created_at:string;run_after:string|null;completed_at:string|null;failed_at:string|null;last_error:string|null}
export async function automationOutcomes(client:StudioPulseClient,workspace:string):Promise<AutomationOutcome[]> {
  const result=await client.rpc('automation_outcomes',{p_workspace_id:workspace});
  if(result.error)fail(result.error);
  return Array.isArray(result.data)?result.data as unknown as AutomationOutcome[]:[];
}
export function notificationData(notification:Notification):Record<string,Json|undefined> {
  return notification.payload&&typeof notification.payload==='object'&&!Array.isArray(notification.payload)?notification.payload:{};
}
