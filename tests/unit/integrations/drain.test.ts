import { describe, expect, it } from 'vitest';

import { drain } from '../../../server/integrations/services';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('working through a queue', () => {
  it('starts everything it claims at once, and lets a slow piece hold up nobody else', async () => {
    const queue = ['slow', ...Array.from({ length: 20 }, (_, i) => `quick ${i}`)];
    const asked: number[] = [];
    const done: string[] = [];
    let release: () => void = () => undefined;
    let running = 0;
    const finished = drain(3, () => true, async (free) => {
      asked.push(free);
      return queue.splice(0, free);
    }, async (item) => {
      running += 1;
      expect(running).toBeLessThanOrEqual(3);
      await (item === 'slow' ? new Promise<void>((resolve) => (release = resolve)) : tick());
      running -= 1;
      done.push(item);
    });
    while (done.length < 20) await tick();
    expect(done).not.toContain('slow');
    release();
    await finished;
    expect(done).toHaveLength(21);
    expect(asked[0]).toBe(3);
    expect(Math.min(...asked)).toBeGreaterThan(0);
  });

  it.each([0, 5, 25])('goes on until nothing is due, with a claim that takes %i ms', async (slow) => {
    // At most five at once, as for one webhook: the rest isn't due while they are under way.
    let left = 20;
    let running = 0;
    let done = 0;
    await drain(10, () => true, async (free) => {
      const count = Math.min(free, left, 5 - running);
      left -= count;
      running += count;
      await new Promise((resolve) => setTimeout(resolve, slow));
      return Array.from({ length: count }, (_, i) => i);
    }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      running -= 1;
      done += 1;
    });
    expect(done).toBe(20);
  });

  it('ends at once when nothing is due', async () => {
    let claims = 0;
    await drain(3, () => true, async () => {
      claims += 1;
      return [];
    }, tick);
    expect(claims).toBe(1);
  });

  it('claims nothing more once it is told to stop, and still waits for what it started', async () => {
    let open = true;
    let claims = 0;
    const done: number[] = [];
    await drain(2, () => open, async () => [(claims += 1), (claims += 1)], async (item) => {
      open = false;
      await tick();
      done.push(item);
    });
    expect(done).toEqual([1, 2]);
  });

  it('waits for what it started when the next claim fails', async () => {
    let claims = 0;
    let saved = false;
    const claim = async () => {
      claims += 1;
      if (claims > 1) throw new Error('database');
      return ['one'];
    };
    await expect(drain(2, () => true, claim, async () => {
      await tick();
      saved = true;
    })).rejects.toThrow('database');
    expect(saved).toBe(true);
  });
});
