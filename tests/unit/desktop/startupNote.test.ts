import { describe, expect, it } from 'vitest';
import type { StartupStatus } from '@studio-pulse/shared-types';
import { startupNote } from '../../../apps/desktop/src/lib/startup';

const status = (over: Partial<StartupStatus>) => ({ registered: true, enabled: true, ...over }) as StartupStatus;

describe('the line under “Launch Studio Pulse when Windows starts”', () => {
  it('says nothing the switch already says', () => {
    expect(startupNote(status({}), false)).toBeNull();
    expect(startupNote(status({ registered: false, enabled: false }), false)).toBeNull();
    expect(startupNote(status({ enabled: false }), false)).toBeNull();
    expect(startupNote(null, true)).toBeNull();
  });

  it('says when its state is unknown', () => {
    expect(startupNote(null, false)).toBe('Status unavailable.');
  });
});
