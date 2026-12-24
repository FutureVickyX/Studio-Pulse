import { describe, expect, it } from 'vitest';
import type { StartupStatus } from '@studio-pulse/shared-types';
import { startupNote } from '../../../apps/desktop/src/lib/startup';

const status = (over: Partial<StartupStatus>) => ({ registered: true, enabled: true, message: null, ...over }) as StartupStatus;

describe('the line under “Launch Studio Pulse when Windows starts”', () => {
  it('says nothing the switch already says', () => {
    expect(startupNote(status({}), false)).toBeNull();
    expect(startupNote(status({ registered: false, enabled: false }), false)).toBeNull();
    expect(startupNote(null, true)).toBeNull();
  });

  it('says when the switch is off although the entry exists, or its state is unknown', () => {
    expect(startupNote(status({ enabled: false }), false)).toContain('Windows will not start it');
    expect(startupNote(null, false)).toBe('Status unavailable.');
  });
});
