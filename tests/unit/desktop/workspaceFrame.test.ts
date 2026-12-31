import { describe, expect, it } from 'vitest';

import { FRAME_SANDBOX, frameAddress, frameMessage, openTeam, passProblem } from '../../../apps/desktop/src/lib/workspaceFrame';

const BASE = 'https://studio.example.com/team';

describe('the workspace’s frame', () => {
  it('shows the configured site and can’t move the app itself elsewhere', () => {
    expect(frameAddress(BASE)).toBe('https://studio.example.com/team/');
    expect(FRAME_SANDBOX.split(' ').filter((token) => /top-navigation|pointer-lock|presentation|orientation/.test(token))).toEqual([]);
  });

  it('is heard only when the message comes from this frame while it shows the workspace', () => {
    const frame = {} as Window;
    const event = { source: frame, origin: 'https://studio.example.com', data: { type: 'page', section: 'tasks' } };
    expect(frameMessage(event, frame, BASE)).toEqual({ type: 'page', section: 'tasks' });
    expect(frameMessage({ ...event, source: {} as Window }, frame, BASE)).toBeNull();
    expect(frameMessage({ ...event, source: null }, null, BASE)).toBeNull();
    for (const origin of ['https://evil.example', 'http://studio.example.com', 'https://studio.example.com.evil.example', 'null', '', 'http://tauri.localhost']) {
      expect(frameMessage({ ...event, origin }, frame, BASE), origin).toBeNull();
    }
    expect(frameMessage({ ...event, data: { type: 'invoke', cmd: 'delete_tracking_events' } }, frame, BASE)).toBeNull();
  });
});

describe('when the server won’t sign it in', () => {
  it('sends people to sign in only when that helps, and never shows a technical message', () => {
    const codes = ['unauthenticated', 'forbidden', 'network', 'rate_limited', 'not_found', 'remote', 'internal', 'not_configured'] as const;
    expect(codes.map((code) => passProblem(code).next)).toEqual(['signIn', 'profile', 'retry', 'retry', 'retry', 'retry', 'retry', 'retry']);
    for (const code of codes) expect(passProblem(code).problem).not.toMatch(/HTTP|function|Supabase|token|_/i);
  });
});

describe('opening a team page', () => {
  it('shows it, and counts each asking so the same page can be asked for again', () => {
    const first = openTeam(null, 'ana', 'tasks');
    expect(first).toEqual({ userId: 'ana', shown: true, target: 'tasks', request: 1, page: 'tasks' });
    expect(openTeam({ ...first, shown: false, page: 'notes' }, 'ana', 'tasks')).toEqual({ ...first, request: 2 });
  });

  it('notifications open over the page that is showing', () => {
    const tasks = openTeam(null, 'ana', 'tasks');
    expect(openTeam(tasks, 'ana', 'notifications')).toMatchObject({ target: 'notifications', page: 'tasks' });
    expect(openTeam(null, 'ana', 'notifications')).toMatchObject({ target: 'notifications', page: 'overview' });
    // Over a page the sidebar doesn't list, nothing is marked.
    expect(openTeam({ ...tasks, page: null }, 'ana', 'notifications')).toMatchObject({ page: null });
  });

  it('starts afresh for another account', () => {
    expect(openTeam({ ...openTeam(null, 'ana', 'tasks'), request: 7 }, 'ben', 'notifications'))
      .toEqual({ userId: 'ben', shown: true, target: 'notifications', request: 1, page: 'overview' });
  });
});
