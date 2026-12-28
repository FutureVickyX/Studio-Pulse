/**
 * What the desktop app and the team workspace (apps/web) say to each other while the app shows the
 * workspace in a frame beside its sidebar (docs/architecture.md §7). Each side first checks who
 * sent a message, then reads it here: anything that isn't exactly one of these is ignored.
 */

import type { WorkspaceSection } from './index';

/** Where the installed app's own page is served from, on Windows. */
export const APP_ORIGIN = 'http://tauri.localhost';

export const WORKSPACE_SECTIONS = [
  'overview', 'projects', 'tasks', 'notes', 'time', 'analytics', 'notifications',
] as const satisfies readonly WorkspaceSection[];

/** The app to the workspace. */
export type AppMessage =
  /** Sign in as this person, once, and open this workspace (null: the one they had open). */
  | { readonly type: 'pass'; readonly tokenHash: string; readonly userId: string; readonly workspaceId: string | null }
  | { readonly type: 'go'; readonly section: WorkspaceSection }
  /** The app's appearance settings; the workspace reads them like its own saved ones. */
  | { readonly type: 'appearance'; readonly appearance: unknown };

/** A key press the app has a shortcut for. */
export interface ForwardedKey {
  readonly key: string;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
}

/** The workspace to the app. */
export type WorkspaceMessage =
  /** Loaded, and waiting for a pass. */
  | { readonly type: 'ready' }
  | { readonly type: 'opened' }
  /** Nobody is signed in: the pass didn't work, or the session ended. */
  | { readonly type: 'closed' }
  /** The page now shown; null for one the app has no entry for. */
  | { readonly type: 'page'; readonly section: WorkspaceSection | null }
  | ({ readonly type: 'key' } & ForwardedKey);

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PASS = /^[A-Za-z0-9_-]{32,256}$/;

type Fields = Readonly<Record<string, unknown>>;

const isSection = (value: unknown): value is WorkspaceSection => (WORKSPACE_SECTIONS as readonly unknown[]).includes(value);
const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const isShort = (value: unknown): value is string => typeof value === 'string' && value.length <= 32;

function fieldsOf(value: unknown): Fields {
  return typeof value === 'object' && value !== null ? (value as Fields) : {};
}

export function readAppMessage(value: unknown): AppMessage | null {
  const { type, tokenHash, userId, workspaceId, section, appearance } = fieldsOf(value);
  switch (type) {
    case 'pass':
      return typeof tokenHash === 'string' && PASS.test(tokenHash) && isId(userId) && (workspaceId === null || isId(workspaceId))
        ? { type, tokenHash, userId: userId.toLowerCase(), workspaceId: workspaceId?.toLowerCase() ?? null }
        : null;
    case 'go':
      return isSection(section) ? { type, section } : null;
    case 'appearance':
      return { type, appearance };
    default:
      return null;
  }
}

export function readWorkspaceMessage(value: unknown): WorkspaceMessage | null {
  const { type, section, key, code, ctrlKey, shiftKey } = fieldsOf(value);
  switch (type) {
    case 'ready':
    case 'opened':
    case 'closed':
      return { type };
    case 'page':
      return section === null || isSection(section) ? { type, section } : null;
    case 'key':
      return isShort(key) && isShort(code) && typeof ctrlKey === 'boolean' && typeof shiftKey === 'boolean'
        ? { type, key, code, ctrlKey, shiftKey }
        : null;
    default:
      return null;
  }
}
