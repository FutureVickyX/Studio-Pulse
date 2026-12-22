import { describe, expect, it } from 'vitest';

import { DEFAULT_APPLICATIONS } from '@studio-pulse/shared-types';
import type { ProcessMatcher } from '@studio-pulse/shared-types';

import {
  isTerminalTool,
  TERMINAL_DETECTION_HINT,
  terminalDetectionHint,
} from '../../../apps/desktop/src/lib/terminalTools';

function app(...matchers: ProcessMatcher[]): { matchers: ProcessMatcher[] } {
  return { matchers };
}

describe('isTerminalTool', () => {
  it('names exactly the built-in command-line tools', () => {
    const tools = DEFAULT_APPLICATIONS.filter(isTerminalTool).map((entry) => entry.id);
    expect(tools).toEqual(['claude-code', 'codex-cli', 'copilot-cli', 'grok-build-cli']);
  });

  it('needs every matcher to be a terminal matcher', () => {
    expect(isTerminalTool(app({ exe: 'claude.exe', host: 'terminal' }))).toBe(true);
    expect(isTerminalTool(app({ exe: 'tool.exe', host: 'terminal' }, { exe: 'tool-gui.exe' }))).toBe(false);
    expect(isTerminalTool(app({ exe: 'Claude.exe', host: null }))).toBe(false);
    expect(isTerminalTool(app())).toBe(false);
  });
});

describe('terminalDetectionHint', () => {
  it('explains a command-line tool only while terminal detection is off', () => {
    const claudeCode = DEFAULT_APPLICATIONS.find((entry) => entry.id === 'claude-code')!;
    const terminal = DEFAULT_APPLICATIONS.find((entry) => entry.id === 'terminal')!;
    expect(terminalDetectionHint(claudeCode, false)).toBe(TERMINAL_DETECTION_HINT);
    expect(terminalDetectionHint(claudeCode, true)).toBeNull();
    expect(terminalDetectionHint(terminal, false)).toBeNull();
  });
});
