import { describe, expect, it } from 'vitest';

import { readAppMessage, readWorkspaceMessage } from '../../../packages/shared-types/src/embed';

const ANA = '3f0a6f0e-0c86-4a57-9a53-1a5a4a5e8f11';
const WS = '9b1de0c4-5f0e-4b0f-8b0a-3f1f0a7c2d22';
const HASH = 'ab12'.repeat(14);
const pass = { type: 'pass', tokenHash: HASH, userId: ANA, workspaceId: WS };

describe('what the workspace takes from the app', () => {
  it('a pass, a page and the look', () => {
    expect(readAppMessage(pass)).toEqual(pass);
    expect(readAppMessage({ ...pass, userId: ANA.toUpperCase(), workspaceId: null })).toEqual({ ...pass, workspaceId: null });
    expect(readAppMessage({ type: 'go', section: 'tasks' })).toEqual({ type: 'go', section: 'tasks' });
    expect(readAppMessage({ type: 'appearance', appearance: { theme: 'light' } })).toEqual({ type: 'appearance', appearance: { theme: 'light' } });
  });

  it.each([
    undefined, null, '', 'ready', [], {}, { type: 'signOut' }, { type: 'ready' },
    { type: 'go' }, { type: 'go', section: 'settings' }, { type: 'go', section: ['tasks'] }, { type: 'go', section: '#/tasks' },
    { ...pass, tokenHash: 'short' }, { ...pass, tokenHash: `${HASH} ` }, { ...pass, tokenHash: 'a'.repeat(300) }, { ...pass, tokenHash: { toString: () => HASH } },
    { ...pass, userId: 'ana' }, { ...pass, userId: `${ANA}0` }, { ...pass, workspaceId: undefined }, { ...pass, workspaceId: '' },
  ])('nothing from %o', (value) => {
    expect(readAppMessage(value)).toBeNull();
  });
});

describe('what the app takes from the workspace', () => {
  const key = { type: 'key', key: '1', code: 'Digit1', ctrlKey: true, shiftKey: false };

  it('where it stands, its page and a key press', () => {
    for (const type of ['ready', 'opened', 'closed']) expect(readWorkspaceMessage({ type, extra: 1 })).toEqual({ type });
    expect(readWorkspaceMessage({ type: 'page', section: 'notes' })).toEqual({ type: 'page', section: 'notes' });
    expect(readWorkspaceMessage({ type: 'page', section: null })).toEqual({ type: 'page', section: null });
    expect(readWorkspaceMessage(key)).toEqual(key);
  });

  it.each([
    undefined, 7, {}, { type: 'pass' }, { type: 'sign_out' }, { type: 'invoke', cmd: 'delete_tracking_events' }, { type: 'page' }, { type: 'page', section: 'admin' },
    { ...key, key: 'x'.repeat(40) }, { ...key, code: 1 }, { ...key, ctrlKey: 'yes' }, { ...key, shiftKey: undefined },
  ])('nothing from %o', (value) => {
    expect(readWorkspaceMessage(value)).toBeNull();
  });
});
