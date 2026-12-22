/**
 * Command-line tools (Claude Code, Codex CLI…) are applications whose matchers all have
 * `host: 'terminal'`. They own no window, so they are counted only by the opt-in terminal
 * detection (`tracking.detectTerminalTools`, off by default). Switching one on without it records
 * nothing, so the views say so next to the tool.
 */

import type { ProcessMatcher } from '@studio-pulse/shared-types';

/** Whether `app` is counted only by terminal detection: it has matchers, all `host: 'terminal'`. */
export function isTerminalTool(app: { readonly matchers: readonly ProcessMatcher[] }): boolean {
  return app.matchers.length > 0 && app.matchers.every((matcher) => matcher.host === 'terminal');
}

/** Under a command-line tool in Settings › Applications, whose Terminal detection card is below. */
export const TERMINAL_DETECTION_HINT = 'Counts only with “Detect AI coding tools in terminals” on (below).';

/** Under a command-line tool in onboarding, where terminal detection is still off. */
export const ONBOARDING_TERMINAL_HINT =
  'Counts only once “Detect AI coding tools in terminals” is on (Settings › Applications, after setup).';

/** The hint for `app` in Settings › Applications, or `null` when it needs none. */
export function terminalDetectionHint(
  app: { readonly matchers: readonly ProcessMatcher[] },
  detectTerminalTools: boolean,
): string | null {
  return !detectTerminalTools && isTerminalTool(app) ? TERMINAL_DETECTION_HINT : null;
}
