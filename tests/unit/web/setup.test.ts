import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { StudioPulseClient } from '@studio-pulse/database';

import { createOnce, NameStep, Onboarding, TeamStep, VISIBILITY_CHOICES } from '../../../apps/web/src/app/Onboarding';
import { InvitationCodes, InviteForm, inviteRoles } from '../../../apps/web/src/components/InviteForm';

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

  it('keeps every code on screen with its address, and says they are shown only here', () => {
    const invitation = { role: 'member', expiresAt: '2026-12-29T12:00:00Z' } as const;
    const html = renderToStaticMarkup(createElement(InvitationCodes, {
      invitations: [{ ...invitation, email: 'mia@studio.example', token: 'code-2' }, { ...invitation, email: 'jo@studio.example', token: 'code-1' }],
    }));
    for (const text of ['mia@studio.example', 'code-2', 'jo@studio.example', 'code-1', 'can’t be shown again', 'doesn’t email']) expect(html).toContain(text);
    expect(html).toContain('aria-label="Copy invitation code for jo@studio.example"');
  });
});
