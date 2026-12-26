/** What is sent to Slack, Google and Figma, and how their answers are read. The answers are fakes. */
import { describe, expect, it } from 'vitest';

import { figmaFileKey, readFigmaFile, refreshFigmaToken } from '../../../server/integrations/figma';
import { createCalendarApi, exchangeGoogleCode } from '../../../server/integrations/google';
import { readConfig, readWebUrl } from '../../../server/integrations/runtime';
import { exchangeSlackSignIn, postSlackMessage } from '../../../server/integrations/slack';
import { calendarEventId } from '../../../server/integrations/calendarSync';
import { channelMessage, escapeSlack, subjectHash } from '../../../server/integrations/slackMessages';
import { slackIdToken } from '../../integration/support/integrations';

const NOW = Date.parse('2026-12-26T10:00:00Z');
const app = { id: 'id', secret: 'secret' };
interface Sent { url: string; init: RequestInit }
function answering(status: number, json: unknown, headers: Record<string, string> = {}) {
  const sent: Sent[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return new Response(typeof json === 'string' ? json : JSON.stringify(json), { status, headers });
  }) as unknown as typeof fetch;
  return { fetcher, sent };
}

describe('Figma links', () => {
  it.each([
    ['https://www.figma.com/design/AbCdEf1234567890/Name?node-id=1-2', 'AbCdEf1234567890'],
    ['https://figma.com/file/AbCdEf1234567890', 'AbCdEf1234567890'],
    ['https://www.figma.com/board/AbCdEf1234567890/x', 'AbCdEf1234567890'],
    ['https://www.figma.com/design/AbCdEf1234567890/branch/ZyXwVu0987654321/Name', 'ZyXwVu0987654321'],
  ])('%s', (link, key) => expect(figmaFileKey(link)).toBe(key));

  it.each(['', 'x', 'http://www.figma.com/design/AbCdEf1234567890', 'https://figma.com.evil.example/design/AbCdEf1234567890', 'https://evilfigma.com/design/AbCdEf1234567890', 'https://www.figma.com/community/file/1234567890', 'https://www.figma.com/design/short', 'https://www.figma.com/design/../../v1/me', 'https://evil.example/?https://www.figma.com/design/AbCdEf1234567890'])('not %s', (link) => expect(figmaFileKey(link)).toBeNull());
});

describe('Figma answers', () => {
  it('keeps the refresh token Figma doesn’t repeat', async () => {
    const { fetcher, sent } = answering(200, { access_token: 'new', expires_in: 100, token_type: 'bearer' });
    expect(await refreshFigmaToken(fetcher, app, 'keep', NOW)).toMatchObject({ accessToken: 'new', refreshToken: 'keep' });
    expect(new Headers(sent[0]?.init.headers).get('Authorization')).toBe(`Basic ${btoa('id:secret')}`);
    expect(sent[0]?.url).not.toContain('keep');
  });

  it.each([[404, 'not_found'], [403, 'auth'], [429, 'retry'], [500, 'retry']])('%i means %s', async (status, reason) => {
    await expect(readFigmaFile(answering(status, {}).fetcher, 't', 'k', NOW)).rejects.toMatchObject({ reason });
  });

  it('refuses an answer that isn’t a file', async () => {
    for (const body of [{}, { file: {} }, [], 'null', '<html>']) await expect(readFigmaFile(answering(200, body).fetcher, 't', 'k', NOW)).rejects.toMatchObject({ name: 'Error' });
  });
});

describe('Google', () => {
  it('needs a refresh token, or the connection would end within the hour', async () => {
    const scope = 'https://www.googleapis.com/auth/calendar.app.created';
    await expect(exchangeGoogleCode(answering(200, { access_token: 'a', scope }).fetcher, app, { code: 'c', redirectUri: 'r', verifier: 'v' }, NOW)).rejects.toThrow();
  });

  it('makes event IDs Google accepts, the same every time', () => {
    const id = calendarEventId({ kind: 'milestone', id: '0190abcd-ef01-7abc-8def-0123456789ab', generation: 12 });
    expect(id).toBe('spm0190abcdef017abc8def0123456789abg12');
    expect(id).toMatch(/^[a-v0-9]{5,1024}$/);
  });

  it('treats an event that comes back cancelled as gone', async () => {
    const api = createCalendarApi(answering(200, { status: 'cancelled' }).fetcher, () => NOW, (run) => run('t'));
    await expect(api.updateEvent('c', { id: 'spt1', title: 't', description: '', day: '2027-01-01', nextDay: '2027-01-02', url: 'https://x.example', source: 's' })).rejects.toMatchObject({ reason: 'not_found' });
  });
});

describe('Slack', () => {
  const claims = { iss: 'https://slack.com', aud: 'id', nonce: 'n', exp: NOW / 1000 + 60, 'https://slack.com/user_id': 'U1', 'https://slack.com/team_id': 'T1' };
  const signIn = (changed: Record<string, unknown>) =>
    exchangeSlackSignIn(answering(200, { ok: true, id_token: slackIdToken({ ...claims, ...changed }) }).fetcher, app, { code: 'c', redirectUri: 'r', nonce: 'n' }, NOW);

  it('accepts an identity made for this app and this request', async () => {
    expect(await signIn({})).toEqual({ userId: 'U1', teamId: 'T1' });
  });
  it.each([[{ iss: 'https://evil.example' }], [{ aud: 'other' }], [{ nonce: 'other' }], [{ exp: NOW / 1000 - 600 }], [{ exp: undefined }], [{ 'https://slack.com/user_id': undefined }]])('refuses %j', async (changed) => {
    await expect(signIn(changed)).rejects.toThrow();
  });

  it('sends the token in a header, never in the address', async () => {
    const { fetcher, sent } = answering(200, { ok: true });
    await postSlackMessage(fetcher, 'xoxb', 'C1', 'hello', NOW);
    expect(sent[0]?.url).toBe('https://slack.com/api/chat.postMessage');
    expect(new Headers(sent[0]?.init.headers).get('Authorization')).toBe('Bearer xoxb');
  });

  it('doesn’t repeat text Slack put where its error code belongs', async () => {
    await expect(postSlackMessage(answering(200, { ok: false, error: 'Token xoxb-123 is bad' }).fetcher, 't', 'C1', 'm', NOW)).rejects.toMatchObject({ code: 'rejected' });
  });
});

describe('Slack messages', () => {
  it('escape what people typed and shorten what is long', () => {
    expect(escapeSlack('<@U1> & <!here>\n\u2028x')).toBe('&lt;@U1&gt; &amp; &lt;!here&gt; x');
    expect(escapeSlack('🎨'.repeat(200))).toBe(`${'🎨'.repeat(139)}…`);
  });

  it('link to where the web app shows it', () => {
    expect(subjectHash('task', 't', 'p')).toBe('#/projects/p?task=t');
    expect(subjectHash('task', 't', null)).toBe('#/tasks/all?task=t');
    expect(subjectHash('milestone', 'm', 'p')).toBe('#/projects/p/milestones');
    expect(subjectHash('deliverable', 'd', 'p')).toBe('#/projects/p/deliverables');
  });

  it('put every kind of event into words', () => {
    const item = (kind: string, data: object) => ({ kind, subjectId: 's', projectId: 'p', title: null, data: data as Record<string, unknown> });
    const task = { title: 'Logo', status: 'review', dueDate: '2027-01-15' };
    const say = (kind: string, data: object) => channelMessage('https://a.example/', [item(kind, data)]).replace(/<[^|>]+\|([^>]+)>/g, '$1');
    expect(say('task.status_changed', { task, change: { from: 'todo', to: 'review' } })).toMatch(/^Logo moved from .+ to .+$/);
    expect(say('task.due_date_changed', { task })).toMatch(/^Logo is now due /);
    expect(say('task.due_date_changed', { task: { title: 'Logo' } })).toBe('Logo no longer has a date');
    expect(say('task.assigned', { task: { ...task, assignee: { name: 'Carol' } } })).toBe('Logo is assigned to Carol');
    expect(say('task.deleted', { task })).toBe('Task deleted: Logo');
    expect(say('project.status_changed', { project: { name: 'Rebrand' }, change: { from: 'active', to: 'on_hold' } })).toBe('Project Rebrand moved from Active to On hold');
    expect(say('milestone.rescheduled', { milestone: { title: 'Draft', targetDate: '2027-02-01' } })).toMatch(/^Milestone Draft is now due /);
    expect(say('deliverable.archived', { deliverable: { title: 'Files' } })).toBe('Deliverable Files was archived');
  });
});

describe('server settings', () => {
  it('turns a provider on only when both of its values are there', () => {
    const env = (values: Record<string, string>) => readConfig((name) => values[name]);
    expect(env({ STUDIO_PULSE_WEB_URL: 'https://app.example', SLACK_CLIENT_ID: 'a', SLACK_CLIENT_SECRET: 'b', GOOGLE_CLIENT_ID: 'c' })).toEqual({ webUrl: 'https://app.example/', apps: { slack: { id: 'a', secret: 'b' } } });
    expect(env({ SLACK_CLIENT_ID: 'a', SLACK_CLIENT_SECRET: 'b' })).toBeNull();
  });

  it('takes only a proper web address', () => {
    expect(readWebUrl('https://app.example')).toBe('https://app.example/');
    expect(readWebUrl('http://localhost:5180/')).toBe('http://localhost:5180/');
    for (const value of [undefined, '', 'app.example', 'http://app.example', 'javascript:alert(1)', 'https://app.example/?x=1']) expect(readWebUrl(value), value).toBeNull();
  });
});
