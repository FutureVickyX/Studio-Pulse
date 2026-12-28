/// <reference types="vite/client" />
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {AUTOMATION_DEFAULTS} from '@studio-pulse/database';
import {DigestBody,NotificationsPanel} from '../../../apps/web/src/views/NotificationsPanel';
import {AutomationView} from '../../../apps/web/src/views/AutomationView';
import type {Notification,NoticeFeed} from '../../../apps/web/src/lib/automation';
import type {Problem} from '../../../apps/web/src/lib/errors';
import {formatDay} from '../../../apps/web/src/lib/format';
import {buildDigest} from '../../../server/automation/digest';

const state=vi.hoisted(()=>({role:'member',items:[] as Notification[],problem:null as Problem|null,loading:false,outcomes:[] as unknown[]}));
vi.mock('../../../apps/web/src/app/workspace',async original=>({...await original<object>(),useWorkspace:()=>({
  client:{},workspace:{id:'workspace',role:state.role},user:{id:'user'},nav:{navigate:vi.fn(),openTask:vi.fn(),showNotifications:vi.fn()},
})}));
vi.mock('../../../apps/web/src/app/automation',()=>({
  automationKey:()=> 'automation:',noticesKey:()=> 'automation:feed',
  useNotificationFeed:()=>({data:state.loading?undefined:feedOf(state.items),problem:state.problem,reload:vi.fn()}),
  useNoticeTab:()=>({data:undefined,problem:null,reload:vi.fn()}),
}));
vi.mock('../../../apps/web/src/lib/store',async original=>({...await original<object>(),useQuery:(key:string|null)=>({
  data:key?.endsWith('preferences')?AUTOMATION_DEFAULTS:key?.endsWith('rules')?{enabled:true,events_enabled:true,reminders_enabled:true,digests_enabled:true}:state.outcomes,problem:null,reload:vi.fn(),
})}));

function feedOf(items:Notification[]):NoticeFeed{
  const unread=items.filter(item=>!item.read_at),unreadByKind:NoticeFeed['unreadByKind']={};
  for(const {kind} of unread)unreadByKind[kind]=(unreadByKind[kind]??0)+1;
  return {items,hasMore:false,unread:unread.length,unreadByKind};
}
const notice=(id:string,over:Partial<Notification>={}):Notification=>({id,workspace_id:'workspace',recipient_id:'user',kind:'assigned',title:`Task ${id}`,
  task_id:'task',project_id:'project',payload:{projectName:'Brand refresh'},created_at:'2026-11-14T10:00:00Z',read_at:null,...over});
const panel=(open=true)=>renderToStaticMarkup(createElement(NotificationsPanel,{open,onClose:()=>{}}));
const tabs=(html:string)=>[...html.matchAll(/<button[^>]*role="tab"[^>]*>(.*?)<\/button>/gs)].map(([,label=''])=>
  label.replace(/<span[^>]*aria-hidden="true"[^>]*>.*?<\/span>/g,'').replace(/<[^>]+>/g,''));

describe('notification and automation screens',()=>{
  beforeEach(()=>{state.role='member';state.items=[];state.problem=null;state.loading=false;state.outcomes=[];});
  it('shows an honest empty state without inventing notifications',()=>{
    const html=panel();
    expect(html).toContain('You’re all caught up');
    expect(html).toContain('Only you see them.');
    expect(tabs(html)).toEqual(['All','Deadlines','Updates','Summaries']);
    expect(html).toMatch(/<button[^>]*disabled[^>]*><span>Mark all read</);
  });
  it('renders nothing inside while it is closed',()=>{
    state.items=[notice('a')];
    expect(panel(false)).not.toMatch(/Task a|Notifications/);
  });
  it('keeps a received notice visible beside an offline error and escapes task content',()=>{
    state.items=[notice('notice',{title:'<script>unsafe</script>'})];
    state.problem={kind:'network',message:'Connection unavailable'};
    const html=panel();
    expect(html).toContain('Connection unavailable');
    expect(tabs(html)).toEqual(['All, 1 unread','Deadlines','Updates, 1 unread','Summaries']);
    expect(html).toContain('&lt;script&gt;unsafe&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('Brand refresh');
    expect(html).toContain('title="Mark read"');
  });
  it('counts unread per tab and names each notice’s kind',()=>{
    state.items=[notice('a',{kind:'overdue'}),notice('b',{kind:'due_today'}),notice('c',{kind:'completed'}),notice('d',{kind:'due_soon',read_at:'2026-11-14T11:00:00Z'})];
    const html=panel();
    expect(tabs(html)).toEqual(['All, 3 unread','Deadlines, 2 unread','Updates, 1 unread','Summaries']);
    expect([...html.matchAll(/class="sp-badge sp-badge--(\w+)[^"]*"[^>]*>(?:<[^>]+>)*([^<]+)/g)].map(([,tone,label])=>[tone,label]))
      .toEqual([['danger','Overdue task'],['warning','Due today'],['success','Task completed'],['info','Due soon']]);
    expect(html.match(/Unread\. /g)).toHaveLength(3);
    expect(html.match(/title="Mark unread"/g)).toHaveLength(1);
  });
  it('says so when there is nothing left to open',()=>{
    state.items=[notice('gone',{task_id:null,project_id:null})];
    const html=panel();
    expect(html).toContain('Related work is no longer available.');
    expect(html).not.toMatch(/<button[^>]*class="web-inbox__notice"/);
  });
  it('distinguishes loading from a confirmed empty inbox',()=>{
    state.loading=true;
    const html=panel();
    expect(html).toContain('Loading your notifications');
    expect(html).not.toContain('You’re all caught up');
  });
  it('shows only implemented delivery and leaves administrator controls read-only for members',()=>{
    const html=renderToStaticMarkup(createElement(AutomationView));
    expect(html).toContain('In-app delivery only');
    expect(html).toContain('Managed by workspace owners and admins');
    expect(html).toContain('Preferred time zone');
    expect(html).not.toContain('Save workspace rules');
    expect(html).not.toContain('Recent automation outcomes');
    expect(html).toContain('not by email or as Windows notifications');
  });
  it('exposes safe operational outcomes and rule controls for administrators',()=>{
    state.role='admin';
    const html=renderToStaticMarkup(createElement(AutomationView));
    expect(html).toContain('Recent automation outcomes');
    expect(html).toContain('Save workspace rules');
    expect(html).toContain('Not what they said, or to whom.');
    expect(html).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
  });
  it('lists outcomes in the shared accessible table with readable labels and no private timing',()=>{
    state.role='owner';
    state.outcomes=[
      {id:'a',kind:'due_soon',state:'retry',attempts:0,created_at:'2026-11-18T00:00:00+00:00',run_after:null,completed_at:null,failed_at:null,last_error:null},
      {id:'b',kind:'assigned',state:'retry',attempts:2,created_at:'2026-11-18T00:00:00+00:00',run_after:'2026-11-18T10:05:00+00:00',completed_at:null,failed_at:null,last_error:'delivery_failed'},
      {id:'c',kind:'awaiting_review',state:'skipped',attempts:1,created_at:'2026-11-17T00:00:00+00:00',run_after:null,completed_at:null,failed_at:null,last_error:null},
    ];
    const html=renderToStaticMarkup(createElement(AutomationView));
    expect(html).toContain('role="region"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('<caption');
    expect(html).toContain('Due soon');
    expect(html).toContain('Awaiting review');
    expect(html).not.toContain('due_soon');
    expect(html).toContain('Retrying');
    expect(html).toContain('Scheduled');
    // An older server's 'skipped' is shown as processed, never as a distinct (preference-revealing) state.
    expect(html).not.toContain('Skipped');
    expect(html).toContain('Couldn’t be delivered');
    expect(html).not.toContain('delivery_failed');
    // Day-level creation renders as that date in every viewer zone, with no time of day.
    expect(html).toContain(formatDay('2026-11-18'));
    expect(html).toContain(formatDay('2026-11-17'));
  });
  it('keeps digest figures honest about what they measure',()=>{
    const digest=buildDigest({kind:'weekly',userId:'user',workspaceId:'workspace',timeZone:'UTC',localDate:'2026-11-16',
      now:Date.parse('2026-11-16T09:00:00Z'),intervals:[],tasks:[],projects:[]});
    const item=notice('digest',{kind:'weekly',title:'Weekly summary',task_id:null,project_id:null,payload:JSON.parse(JSON.stringify(digest)) as Notification['payload']});
    state.items=[item];
    const days=`${formatDay('2026-11-09')} – ${formatDay('2026-11-15')}`;
    // The list says what it covers; the summary itself opens in a dialog on demand.
    expect(panel()).toContain(`${days} · 0m active`);
    expect(panel()).not.toContain('Foreground application time');
    const body=renderToStaticMarkup(createElement(DigestBody,{item,onOpenTask:()=>{}}));
    expect(body).toContain(`${days} · UTC`);
    for(const label of ['not manual or billable time','Your tasks completed in period (still done)','Unattributed active time','Foreground application time'])expect(body).toContain(label);
    // A section with nothing in it is left out.
    expect(body).not.toContain('Upcoming and overdue work');
  });
  it('does not guess at a summary from a newer version',()=>{
    const item=notice('digest',{kind:'daily',title:'Daily summary',task_id:null,project_id:null,payload:{formatVersion:2}});
    state.items=[item];
    expect(panel()).not.toContain('active');
    expect(renderToStaticMarkup(createElement(DigestBody,{item,onOpenTask:()=>{}}))).toContain('Summary unavailable');
  });
});
