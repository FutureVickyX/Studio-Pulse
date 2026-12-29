/** Signing in happens on the website, in a browser tab. The app has no form for it. */
/// <reference types="vite/client" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SignInButton } from '../../../apps/desktop/src/views/settings/accountForms';

const action = vi.hoisted(() => ({ pending: false, error: null as unknown, data: null as unknown }));
vi.mock('../../../apps/desktop/src/hooks/useCloud', () => ({
  storeAccount: () => {},
  useCommandAction: () => ({ ...action, clearError: () => {}, run: () => {} }),
}));

const sources = import.meta.glob<string>('../../../apps/desktop/src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true });

describe('signing in from the app', () => {
  beforeEach(() => { action.error = null; });

  it('is one button, which says that the browser opens', () => {
    const html = renderToStaticMarkup(createElement(SignInButton));
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain('Sign in');
    expect(html).toContain('browser');
  });

  it('never asks for a password or makes an account in the app', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    const asking = Object.entries(sources).filter(([, text]) => /PasswordInput|type="password"|autoComplete="(current|new)-password"|sign_up|Create an account/.test(text));
    expect(asking.map(([file]) => file)).toEqual([]);
  });
});
