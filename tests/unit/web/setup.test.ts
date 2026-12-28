import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { StudioPulseClient } from '@studio-pulse/database';

import { createOnce, NameStep, Onboarding, TeamStep, VISIBILITY_CHOICES } from '../../../apps/web/src/app/Onboarding';
import { INVITE_CODE_MISSING, InviteCodeField } from '../../../apps/web/src/components/InviteCodeField';
import { InvitationCode, InviteForm, inviteRoles } from '../../../apps/web/src/components/InviteForm';
import { acceptInvitation } from '../../../apps/web/src/lib/api';
import type { ProblemError } from '../../../apps/web/src/lib/errors';
import { formatInviteCode, readInviteCode } from '../../../apps/web/src/lib/model';

const noop = () => {};

/** Workspaces the account belongs to, and what was asked of the database. */
function account(workspaces: { workspace_id: string; name: string; role: string }[] = []) {
  const calls: string[] = [];
  const client = {
    rpc: async (name: string, args?: { p_name: string }) => {
      calls.push(name);
      return name === 'my_workspaces' ? { data: workspaces, error: null } : { data: { id: 'new', name: args?.p_name }, error: null };
    },
    from: (table: string) => ({
      update: (values: { name: string }) => ({
        eq: async (_: string, id: string) => {
          calls.push(`${table} ${id}: ${values.name}`);
          return { error: null, count: 1 };
        },
      }),
    }),
  } as unknown as StudioPulseClient;
  return { client, calls };
}

describe('Creating the workspace once', () => {
  it('just creates it the first time', async () => {
    const { client, calls } = account();
    expect(await createOnce(client, 'Northwind', false)).toBe('new');
    expect(calls).toEqual(['create_workspace']);
  });

  it('creates it on a retry when the first attempt really failed', async () => {
    const { client, calls } = account();
    expect(await createOnce(client, 'Northwind', true)).toBe('new');
    expect(calls).toEqual(['my_workspaces', 'create_workspace']);
  });

  it('uses the one that landed although its answer was lost, under the name typed last', async () => {
    const same = account([{ workspace_id: 'w1', name: 'Northwind', role: 'owner' }]);
    expect(await createOnce(same.client, ' Northwind ', true)).toBe('w1');
    expect(same.calls).toEqual(['my_workspaces']);

    const renamed = account([{ workspace_id: 'w1', name: 'Northwind', role: 'owner' }]);
    expect(await createOnce(renamed.client, 'Fable House', true)).toBe('w1');
    expect(renamed.calls).toEqual(['my_workspaces', 'workspaces w1: Fable House']);
  });

  it('never takes a workspace someone else owns for it', async () => {
    const { client, calls } = account([{ workspace_id: 'w2', name: 'Northwind', role: 'member' }]);
    expect(await createOnce(client, 'Northwind', true)).toBe('new');
    expect(calls).toContain('create_workspace');
  });
});

describe('Workspace setup screens', () => {
  const team = (over: Partial<Parameters<typeof TeamStep>[0]> = {}) =>
    renderToStaticMarkup(createElement(TeamStep, {
      name: 'Northwind', visibility: 'private', onVisibility: noop, created: false, pending: false, problem: null,
      onBack: noop, onSkip: noop, onSubmit: noop, ...over,
    }));

  it('starts at the first of three steps, with joining beside it and a way out', () => {
    const html = renderToStaticMarkup(createElement(Onboarding, { client: {} as StudioPulseClient, email: 'ana@northwind.example', onJoined: vi.fn() }));
    expect(html).toMatch(/aria-current="step"[^>]*>.*?Workspace/);
    for (const text of ['Create workspace', 'Join workspace', 'Set up your workspace', 'Signed in as ana@northwind.example', 'Log out']) expect(html).toContain(text);
  });

  it('creates nothing on the first step', () => {
    const html = renderToStaticMarkup(createElement(NameStep, { name: '', onName: noop, onContinue: noop }));
    expect(html).toContain('Continue');
    expect(html).not.toContain('Create workspace');
  });

  it('starts from private and says what each choice shows to whom', () => {
    const html = team();
    expect(html).toMatch(/value="private"[^>]*checked|checked=""[^>]*value="private"/);
    expect(html.match(/type="radio"/g)).toHaveLength(VISIBILITY_CHOICES.length);
    expect(html).toContain('Back');
  });

  it('keeps a created workspace when the setting fails: retry it or go on, but not back', () => {
    const html = team({ created: true, visibility: 'admins', problem: { kind: 'network', message: 'No connection.' } });
    expect(html).toContain('Northwind was created');
    expect(html).toContain('Try again');
    expect(html).toContain('Continue without saving');
    expect(html).not.toMatch(/>Back<|>Create workspace</);
  });
});

describe('Inviting people', () => {
  it('offers the roles the inviter may give', () => {
    expect([inviteRoles('owner'), inviteRoles('admin'), inviteRoles('member')]).toEqual([['member', 'admin'], ['member'], []]);
    const form = (role: 'owner' | 'admin') => renderToStaticMarkup(createElement(InviteForm, { client: {} as StudioPulseClient, workspaceId: 'w1', role }));
    expect(form('owner')).toContain('<select');
    expect(form('admin')).not.toContain('<select');
  });

  it('shows a new code and its copy button, and nothing else on screen', () => {
    const html = renderToStaticMarkup(createElement(InvitationCode, { email: 'mia@studio.example', code: '048291' }));
    expect(html.replace(/<[^>]+>/g, ' ').trim()).toBe('048 291');
    // Whose it is stays with the button, for people who can't see what was typed above.
    expect(html).toContain('aria-label="Copy the invitation code for mia@studio.example"');
  });

  it('shows no code before one is made', () => {
    const html = renderToStaticMarkup(createElement(InviteForm, { client: {} as StudioPulseClient, workspaceId: 'w1', role: 'owner' }));
    expect(html).not.toContain('Copy');
  });
});

describe('Joining with a code', () => {
  const answering = (result: { data: string | null; error: unknown }, memberships: readonly string[] = []) => {
    const calls: unknown[] = [];
    const mine = { data: memberships.map((id) => ({ workspace_id: id, name: id, role: 'member', time_entry_visibility: 'private' })), error: null };
    const client = { rpc: async (...args: unknown[]) => { calls.push(args); return args[0] === 'my_workspaces' ? mine : result; } } as unknown as StudioPulseClient;
    return { client, calls };
  };

  it('reads the six digits however they were copied, and nothing else', () => {
    for (const text of ['048291', '048 291', '048-291', ' 048\u00a0291 ', '048\u2013291', '0 4 8 2 9 1']) expect(readInviteCode(text)).toBe('048291');
    for (const text of ['', '04829', '0482911', '04829a', 'code 048291', '048.291', '٠٤٨٢٩١']) expect(readInviteCode(text)).toBeNull();
    expect(formatInviteCode('048291')).toBe('048 291');
  });

  it('asks for a six-digit code with the number keys, in both places', () => {
    const field = (error: string | null) => renderToStaticMarkup(createElement(InviteCodeField, { id: 'code', value: '048 291', onChange: noop, error }));
    const html = field(null);
    expect(html).toMatch(/<input[^>]*inputMode="numeric"/);
    expect(html).toMatch(/<input[^>]*autoComplete="one-time-code"/i);
    expect(html).toContain('value="048 291"');
    expect(html).not.toContain('aria-invalid="true"');
    expect(field(INVITE_CODE_MISSING)).toContain('Enter the 6-digit code you were sent.');
    expect(field(INVITE_CODE_MISSING)).toContain('aria-invalid="true"');
  });

  it('joins with it, as text so that a leading zero counts', async () => {
    const { client, calls } = answering({ data: 'w1', error: null });
    expect(await acceptInvitation(client, '048291', [])).toBe('w1');
    // One request counts the try, the next says whether it was right.
    expect(calls).toEqual([['enter_invitation_code', { p_code: '048291' }], ['join_workspace']]);
  });

  it('still takes the 64-character codes that were sent before', async () => {
    const long = '0123456789abcdef'.repeat(4);
    expect(readInviteCode(` ${long.toUpperCase()}\n`)).toBe(long);
    expect(readInviteCode(long.slice(1))).toBeNull();
    const { client, calls } = answering({ data: 'w1', error: null });
    expect(await acceptInvitation(client, long, [])).toBe('w1');
    expect(calls).toEqual([['accept_invitation', { p_token: long }]]);
  });

  it('after an answer that was lost, finds the workspace already joined instead of blaming the code', async () => {
    const { client } = answering({ data: null, error: null }, ['w0', 'w1']);
    expect(await acceptInvitation(client, '048291', ['w0'])).toBe('w1');
  });

  it('one sentence for a wrong, expired, cancelled or locked code; other problems keep their own', async () => {
    const problem = (result: { data: null; error: unknown }) => acceptInvitation(answering(result, ['w0']).client, '048291', ['w0']).catch((error: ProblemError) => error.problem);
    expect(await problem({ data: null, error: null })).toMatchObject({ kind: 'invalid', message: 'That code isn’t valid. Check it, or ask for a new one.' });
    expect(await problem({ data: null, error: { message: 'TypeError: Failed to fetch', code: '' } })).toMatchObject({ kind: 'network' });
  });
});
