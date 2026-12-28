/** The team workspace's frame. Pure helpers, unit-tested in tests/unit/desktop. */

import type { CommandErrorCode, WorkspaceSection } from '@studio-pulse/shared-types';
import { readWorkspaceMessage } from '@studio-pulse/shared-types/embed';
import type { WorkspaceMessage } from '@studio-pulse/shared-types/embed';

/** What the framed site may do. Not: move the app's own window somewhere else. */
export const FRAME_SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals';

/** The frame's address, for a workspace at `base` (`AppInfo.workspaceUrl`, without a trailing slash). */
export function frameAddress(base: string): string {
  return `${base}/`;
}

/** A message, if it comes from the workspace itself in this frame. */
export function frameMessage(
  event: Pick<MessageEvent, 'source' | 'origin' | 'data'>,
  frame: MessageEventSource | null | undefined,
  base: string,
): WorkspaceMessage | null {
  if (!frame || event.source !== frame || event.origin !== new URL(base).origin) return null;
  return readWorkspaceMessage(event.data);
}

/** Why the workspace isn't open, in place of it. `signIn`: trying again won't help before that. */
export interface FrameProblem {
  readonly problem: string;
  readonly signIn: boolean;
}

export const NO_ANSWER: FrameProblem = { problem: 'It isn’t answering. Check your internet connection and try again.', signIn: false };
export const CLOSED: FrameProblem = { problem: 'You’re no longer signed in to it. Try again.', signIn: false };

/** The server wouldn't sign the workspace in. */
export function passProblem(code: CommandErrorCode): FrameProblem {
  switch (code) {
    case 'unauthenticated':
      return { problem: 'Your sign-in has expired.', signIn: true };
    case 'forbidden':
      return { problem: 'Log out in Settings › Profile, then sign in again with your password.', signIn: true };
    case 'network':
      return NO_ANSWER;
    case 'rate_limited':
      return { problem: 'Too many tries. Wait a minute, then try again.', signIn: false };
    default:
      return { problem: 'Something went wrong. Try again in a moment.', signIn: false };
  }
}

/** What the main area shows of the workspace. Kept with whose it is: another account starts afresh. */
export interface TeamView {
  readonly userId: string;
  readonly shown: boolean;
  /** Asked for last; `request` counts the asking, so the same page can be asked for again. */
  readonly target: WorkspaceSection;
  readonly request: number;
  /** The page it is on, to mark in the sidebar. */
  readonly page: WorkspaceSection | null;
}

/** Notifications open over the page that is showing, so what is marked stays as it was. */
export function openTeam(current: TeamView | null, userId: string, target: WorkspaceSection): TeamView {
  const before = current?.userId === userId ? current : null;
  return {
    userId, target, shown: true,
    request: (before?.request ?? 0) + 1,
    page: target !== 'notifications' ? target : before ? before.page : 'overview',
  };
}
