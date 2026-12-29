/**
 * Inside the desktop app: the app shows this page in a frame beside its own sidebar, and that
 * sidebar, its settings and its shortcuts stay in charge (docs/workspace.md §3.3).
 *
 * Only the app may frame this site (`frame-ancestors`, securityHeaders.ts), and only messages from
 * the page around this one, at the app's own address, are read.
 */

import { APP_ORIGIN, readAppMessage } from '@studio-pulse/shared-types/embed';
import type { AppMessage, WorkspaceMessage } from '@studio-pulse/shared-types/embed';
import { isTypingTarget, parseAppearance, storePreference } from '@studio-pulse/ui';

import { APPEARANCE_KEY } from './preferences';
import { formatLocation, parseLocation } from './router';

/** While developing, also the desktop's dev server. */
const APP_ORIGINS: readonly string[] = import.meta.env.DEV ? [APP_ORIGIN, 'http://127.0.0.1:1420'] : [APP_ORIGIN];

/** The app's address when the page straight around this one is the app; otherwise null. */
export function appAround(page: Pick<Window, 'parent' | 'location'>, origins = APP_ORIGINS): string | null {
  if (page.parent === page) return null;
  const around = page.location.ancestorOrigins?.[0];
  return around !== undefined && origins.includes(around) ? around : null;
}

const app = typeof window === 'undefined' ? null : appAround(window);

export const embedded = app !== null;

export function tellApp(message: WorkspaceMessage): void {
  if (app !== null) window.parent.postMessage(message, app);
}

/** Returns how to stop. */
export function onAppMessage(handle: (message: AppMessage) => void): () => void {
  if (app === null) return () => {};
  const listener = (event: MessageEvent) => {
    if (event.source !== window.parent || event.origin !== app) return;
    const message = readAppMessage(event.data);
    if (message) handle(message);
  };
  window.addEventListener('message', listener);
  return () => window.removeEventListener('message', listener);
}

/** The app's shortcuts that work from in here. Its Ctrl+K isn't one: the workspace has its own search. */
export function isAppShortcut(event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>, typing: boolean): boolean {
  if (event.altKey || event.metaKey) return false;
  if (!event.ctrlKey) return event.key === '?' && !typing;
  if (event.shiftKey) return event.code === 'KeyP';
  // By position for other keyboard layouts, but not the number pad's arrows and End.
  if (/^Digit\d$/.test(event.code) || /^\d$/.test(event.key)) return true;
  return event.code === 'Comma' || event.key === ',' || (event.code === 'KeyB' && !typing);
}

/** Called once, before anything is rendered: the app chooses the page and the look, and hears its shortcuts. */
export function followApp(): void {
  if (!embedded) return;
  onAppMessage((message) => {
    if (message.type === 'go') {
      // Notifications open over the page that is showing.
      window.location.hash = message.section === 'notifications'
        ? formatLocation({ ...parseLocation(window.location.hash), notifications: true })
        : message.section === 'overview' ? '#/' : `#/${message.section}`;
    } else if (message.type === 'appearance') {
      storePreference(APPEARANCE_KEY, parseAppearance, JSON.stringify(message.appearance));
    }
  });
  window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || document.querySelector('dialog[open], [role="menu"]')) return;
    if (!isAppShortcut(event, isTypingTarget(event.target))) return;
    event.preventDefault();
    const { key, code, ctrlKey, shiftKey } = event;
    if (!event.repeat) tellApp({ type: 'key', key, code, ctrlKey, shiftKey });
  });
}
