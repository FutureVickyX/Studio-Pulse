/**
 * "Getting started" on Home, from what this device really has. Pure, unit-tested in tests/unit/desktop.
 */

import type { AccountStatus, ApplicationDefinition, Route, StartupStatus } from '@studio-pulse/shared-types';
import type { SetupTask } from '@studio-pulse/ui';
import { accountName, selectedWorkspace } from './account';
import { plural } from './format';

/** `undefined` while it loads, `null` when it couldn't be read. */
export type Loaded<T> = T | null | undefined;

export interface SetupFacts {
  readonly applications: Loaded<readonly Pick<ApplicationDefinition, 'enabled'>[]>;
  /** Anything has been recorded on this device. */
  readonly recorded: Loaded<boolean>;
  readonly startup: Loaded<Pick<StartupStatus, 'enabled'>>;
  readonly account: Loaded<AccountStatus>;
}

/** The value, or which of the two reasons there is none. */
export function loaded<T>(value: T | null | undefined, error: unknown): Loaded<T> {
  return value ?? (error ? null : undefined);
}

/**
 * The steps to show, or none: while anything still loads (so nothing flashes) and once all are done.
 * A step whose facts couldn't be read is left out rather than guessed.
 */
export function gettingStartedTasks(facts: SetupFacts, go: (route: Route) => void, signIn: () => void): SetupTask[] {
  const { applications, recorded, startup, account } = facts;
  if ([applications, recorded, startup, account].includes(undefined)) return [];

  const tasks: SetupTask[] = [];
  if (applications) {
    const enabled = applications.filter((app) => app.enabled).length;
    tasks.push({
      id: 'applications', title: 'Choose your apps', done: enabled > 0,
      detail: enabled > 0 ? `${plural(enabled, 'application is', 'applications are')} tracked` : 'Nothing is recorded until at least one is on',
      action: { label: 'Choose apps', onSelect: () => go('settings/applications') },
    });
  }
  if (typeof recorded === 'boolean') {
    tasks.push({
      id: 'activity', title: 'Record your first activity', done: recorded,
      detail: recorded ? 'Your time is on the Activities page' : 'Open one of the tracked apps and its time appears here',
    });
  }
  if (startup) {
    tasks.push({
      id: 'startup', title: 'Start with Windows', done: startup.enabled, optional: true,
      detail: startup.enabled ? 'Studio Pulse opens when you sign in to Windows' : 'Time is only tracked while Studio Pulse is running',
      action: { label: 'Open settings', onSelect: () => go('settings/general') },
    });
  }
  if (account) tasks.push(...accountTasks(account, go, signIn));
  return tasks.every((task) => task.done) ? [] : tasks;
}

/** Skipping the sign-in leaves the workspace out as well, until there is an account to choose one for. */
export function skippedSteps(skipped: readonly string[], account: Loaded<Pick<AccountStatus, 'state'>>): readonly string[] {
  return account?.state === 'signedOut' && skipped.includes('account') ? [...skipped, 'workspace'] : skipped;
}

/**
 * None without a sync server. None for an expired session either: that account was set up before, and
 * the sidebar already asks to sign in again.
 */
function accountTasks(account: AccountStatus, go: (route: Route) => void, signIn: () => void): SetupTask[] {
  if (account.state !== 'signedIn' && account.state !== 'signedOut') return [];
  const signedIn = account.state === 'signedIn';
  const chosen = signedIn && account.syncWorkspaceId !== null;
  const workspace = selectedWorkspace(account);
  return [
    {
      id: 'account', title: 'Sign in', done: signedIn, optional: true,
      detail: signedIn ? accountName(account) : 'Only needed to share your time with a workspace',
      action: { label: 'Sign in', onSelect: signIn },
    },
    {
      id: 'workspace', title: 'Choose a workspace', done: chosen, optional: true,
      detail: chosen ? workspace?.name ?? 'Chosen in your profile'
        : signedIn ? 'Nothing is uploaded until you choose one' : 'After you sign in',
      action: signedIn ? { label: 'Choose workspace', onSelect: () => go('settings/profile') } : undefined,
    },
  ];
}
