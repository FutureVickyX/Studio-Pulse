/** While the workspace loads inside the desktop app, nothing may look like the website's login page. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Loaded here once, so that a busy computer's first load doesn't count against a test's time limit.
import '../../../apps/web/src/app/AuthLayout';

const load = async (embedded: boolean) => {
  vi.resetModules();
  vi.doMock('../../../apps/web/src/lib/embed', () => ({ embedded, onAppMessage: () => () => {}, tellApp: () => {}, followApp: () => {} }));
  const { AuthLayout, Boot, OutsideCard } = await import('../../../apps/web/src/app/AuthLayout');
  return {
    boot: renderToStaticMarkup(createElement(Boot)),
    problem: renderToStaticMarkup(createElement(AuthLayout, null, createElement(OutsideCard, { title: 'Studio Pulse workspace', children: 'It didn’t load' }))),
  };
};
afterEach(() => vi.doUnmock('../../../apps/web/src/lib/embed'));

const LOGIN_LOOK = /web-entry|Tracker fit|<svg/;

describe('before the workspace is there', () => {
  it('in the app, shows lines loading and no logo, campaign line or card', async () => {
    const { boot, problem } = await load(true);
    expect(boot).toContain('Loading your workspace');
    expect(boot).not.toMatch(LOGIN_LOOK);
    expect(problem).toContain('It didn’t load');
    expect(problem).not.toMatch(LOGIN_LOOK);
  });

  it('on the website, keeps the page people sign in on', async () => {
    const { boot } = await load(false);
    expect(boot).toMatch(LOGIN_LOOK);
  });
});
