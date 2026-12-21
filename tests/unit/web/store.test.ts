import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearQueries, holdsRow, readQueryData, seedQueryData, setQueryData } from '../../../apps/web/src/lib/store';

afterEach(() => clearQueries());

describe('holdsRow: which realtime deletes concern this workspace', () => {
  it('finds a row in a cached list or a single cached row, only under the prefix', () => {
    seedQueryData('ws:a:tasks', [{ id: 't1' }, { id: 't2' }]);
    seedQueryData('ws:a:task:t1:subtasks', [{ id: 's1' }]);
    seedQueryData('ws:a:profile', { id: 'p1' });
    seedQueryData('ws:b:notes', [{ id: 'n1' }]);

    expect(holdsRow('ws:a:', 't2')).toBe(true);
    expect(holdsRow('ws:a:', 's1')).toBe(true);
    expect(holdsRow('ws:a:', 'p1')).toBe(true);
    // Another workspace's row, or a row nobody has loaded, is not ours.
    expect(holdsRow('ws:a:', 'n1')).toBe(false);
    expect(holdsRow('ws:a:', 'unknown')).toBe(false);
  });

  it('ignores empty and non-row data', () => {
    seedQueryData('ws:a:count', 3);
    seedQueryData('ws:a:nothing', null);
    expect(holdsRow('ws:a:', '3')).toBe(false);
  });
});

describe('setQueryData: only a loaded value is updated', () => {
  type Row = { id: string; title: string };

  it('updates a loaded value with what the mutation returned', () => {
    seedQueryData<Row[]>('ws:a:notes', [{ id: 'n1', title: 'Old' }, { id: 'n2', title: 'Other' }]);
    setQueryData<Row[]>('ws:a:notes', (list) => list.map((n) => (n.id === 'n1' ? { ...n, title: 'New' } : n)));
    expect(readQueryData('ws:a:notes')).toEqual([{ id: 'n1', title: 'New' }, { id: 'n2', title: 'Other' }]);
  });

  it('creates nothing for a key that holds no data: a save finishing after clearQueries leaves no partial list', () => {
    seedQueryData<Row[]>('ws:a:notes', [{ id: 'n1', title: 'Old' }, { id: 'n2', title: 'Other' }]);
    clearQueries(); // a share link opened, or another user signed in, while the save was out
    const update = vi.fn((list: Row[]) => list.map((n) => (n.id === 'n1' ? { ...n, title: 'New' } : n)));
    setQueryData<Row[]>('ws:a:notes', update);
    setQueryData<Row[]>('ws:a:never-loaded', update);
    expect(update).not.toHaveBeenCalled();
    // Nothing is cached, so the next view of the list loads it whole.
    expect(readQueryData('ws:a:notes')).toBeUndefined();
    expect(readQueryData('ws:a:never-loaded')).toBeUndefined();
    expect(holdsRow('ws:a:', 'n1')).toBe(false);
  });
});
