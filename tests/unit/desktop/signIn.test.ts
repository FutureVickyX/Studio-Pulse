/** The sign-in window: the only place in the app with a password field. */
/// <reference types="vite/client" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountStatus } from '@studio-pulse/shared-types';
import { SignInApp } from '../../../apps/desktop/src/signIn/SignInApp';

const account = vi.hoisted(() => ({ data: undefined as Partial<AccountStatus> | undefined, error: null as Error | null }));
vi.mock('../../../apps/desktop/src/hooks/useCloud', () => ({
  useAccount: () => account,
  useCommandAction: () => ({ pending: false, error: null, clearError: () => {}, run: () => {} }),
}));

const html = () => renderToStaticMarkup(createElement(SignInApp));
beforeEach(() => { account.data = { state: 'signedOut', email: null }; account.error = null; });

describe('the sign-in window', () => {
  it('asks for an address and a password, or offers to create an account', () => {
    expect(html().match(/<input/g)).toHaveLength(2);
    expect(html()).toMatch(/<h1[^>]*>Sign in</);
    expect(html()).toContain('Create an account');
  });

  it('after a sign-in expired, is about that account and no other', () => {
    account.data = { state: 'sessionExpired', email: 'sam@studio.example' };
    expect(html()).toContain('value="sam@studio.example"');
    expect(html()).toContain('Sign in again');
    expect(html()).not.toContain('Create an account');
  });

  it('waits for who that is, but not when it can’t be read', () => {
    account.data = undefined;
    expect(html()).toBe('');
    account.error = new Error('No answer');
    expect(html()).toMatch(/<h1[^>]*>Sign in</);
  });
});
