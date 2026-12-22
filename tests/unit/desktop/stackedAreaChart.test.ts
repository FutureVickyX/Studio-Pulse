/// <reference types="vite/client" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

// By relative path, as the AreaChart tests: the package entry also loads stylesheets and assets.
import { ChartTooltip, stepIndex } from '../../../packages/ui/src/charts';
import {
  monotoneSlopes,
  StackedAreaChart,
  stackedBands,
  stackSlopes,
  stackTops,
} from '../../../packages/ui/src/StackedAreaChart';
import type { StackedAreaChartProps } from '../../../packages/ui/src/StackedAreaChart';

const HOUR = 3_600_000;

/** Small seeded generator, so a failure repeats. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

/** The value of a cubic with these end values and slopes at `t` (0..1) of the way along. */
function cubicAt(y0: number, y1: number, m0: number, m1: number, run: number, t: number): number {
  const c0 = y0 + (run * m0) / 3;
  const c1 = y1 - (run * m1) / 3;
  const u = 1 - t;
  return u ** 3 * y0 + 3 * u ** 2 * t * c0 + 3 * u * t ** 2 * c1 + t ** 3 * y1;
}

describe('stackTops', () => {
  it('adds the series up from the bottom, point by point', () => {
    expect(stackTops([[1, 2, 3], [4, 0, 1]], 3)).toEqual([
      [1, 4],
      [3, 4],
      [6, 5],
    ]);
  });

  it('counts missing, negative and non-finite values as nothing', () => {
    expect(stackTops([[Number.NaN, 2], [-3, Number.POSITIVE_INFINITY], [1]], 2)).toEqual([
      [0, 0, 1],
      [2, 0, 1],
    ]);
  });

  it('has nothing to add without points or series', () => {
    expect(stackTops([], 2)).toEqual([[], []]);
    expect(stackTops([[], []], 0)).toEqual([]);
  });
});

describe('monotoneSlopes', () => {
  it("gives d3's curveMonotoneX slopes", () => {
    // d3-shape's own example: M0,1 C0.333,2 0.667,3 1,3 C1.333,3 1.667,1 2,1 C2.333,1 2.667,2 3,3
    expect(monotoneSlopes([0, 1, 2, 3], [1, 3, 1, 3])).toEqual([3, 0, 0, 3]);
  });

  it('is flat at peaks, troughs and level stretches, and steepest inside a climb', () => {
    const slopes = monotoneSlopes([0, 1, 2, 3, 4], [0, 1, 3, 3, 0]);
    expect(slopes[1]).toBeGreaterThan(0);
    expect(slopes[2]).toBe(0);
    expect(Math.abs(slopes[3]!)).toBe(0);
  });

  it('handles no points, one point and a straight line of two', () => {
    expect(monotoneSlopes([], [])).toEqual([]);
    expect(monotoneSlopes([5], [9])).toEqual([0]);
    expect(monotoneSlopes([0, 2], [1, 5])).toEqual([2, 2]);
  });
});

describe('stackSlopes', () => {
  it('leaves a single series exactly as the monotone curve', () => {
    const next = random(3);
    for (let round = 0; round < 50; round += 1) {
      const ys = Array.from({ length: 12 }, () => (next() < 0.3 ? 0 : next() * 100));
      const xs = ys.map((_, index) => index * 7);
      stackSlopes(xs, [ys])[0]!.forEach((slope, index) => expect(slope).toBeCloseTo(monotoneSlopes(xs, ys)[index]!, 9));
    }
  });

  it('parts two tops that meet at a point without letting them cross', () => {
    // Separately, the lower curve would leave the shared point rising and the upper one flat.
    const xs = [0, 1, 2];
    const lower = [0, 1, 4];
    const upper = [3, 1, 4];
    expect(monotoneSlopes(xs, lower)[1]).toBeGreaterThan(monotoneSlopes(xs, upper)[1]!);
    const [low, high] = stackSlopes(xs, [lower, upper]);
    expect(low![1]).toBe(high![1]);
  });

  it('never crosses bands, dips below zero or leaves the range of two neighbouring days', () => {
    const next = random(11);
    let worst = 0;
    for (let round = 0; round < 300; round += 1) {
      const count = 1 + Math.floor(next() * 6);
      const length = 2 + Math.floor(next() * 14);
      // Sparse days and flat repeats are where independent curves cross.
      const points = Array.from({ length }, () =>
        Array.from({ length: count }, () => (next() < 0.4 ? 0 : next() < 0.2 ? 50 : next() * 100)),
      );
      const xs = points.map((_, index) => index * (1 + next() * 0.0001) * 8);
      const tops = stackTops(points, count);
      const slopes = stackSlopes(xs, tops);
      for (let index = 0; index < length - 1; index += 1) {
        const run = xs[index + 1]! - xs[index]!;
        for (let step = 0; step <= 10; step += 1) {
          let below = 0;
          tops.forEach((top, series) => {
            const value = cubicAt(top[index]!, top[index + 1]!, slopes[series]![index]!, slopes[series]![index + 1]!, run, step / 10);
            const lowest = Math.max(below, Math.min(top[index]!, top[index + 1]!));
            worst = Math.max(worst, lowest - value, value - Math.max(top[index]!, top[index + 1]!));
            below = value;
          });
        }
      }
    }
    expect(worst).toBeLessThan(1e-9);
  });
});

describe('stackedBands', () => {
  it('closes each area along the top of the band below it', () => {
    const [first, second] = stackedBands([0, 3], [[3, 6], [6, 9]], 10);
    expect(first).toEqual({ area: 'M0,7 C1,6 2,5 3,4 L3,10 C2,10 1,10 0,10 Z', line: 'M0,7 C1,6 2,5 3,4' });
    expect(second).toEqual({ area: 'M0,4 C1,3 2,2 3,1 L3,4 C2,5 1,6 0,7 Z', line: 'M0,4 C1,3 2,2 3,1' });
  });

  it('draws no line where a series has no time, so it never covers the one below', () => {
    const xs = [0, 1, 2, 3, 4, 5];
    const lines = stackedBands(xs, stackTops([[5, 0], [5, 0], [5, 2], [5, 0], [5, 0], [5, 1]], 2), 10).map((band) => band.line);
    expect(lines[0]!.match(/M/g)).toHaveLength(1);
    expect(lines[0]!.match(/C/g)).toHaveLength(5);
    // Up and down around the third day, then up to the last.
    expect(lines[1]!.match(/M[^ ]*/g)).toEqual(['M1,5', 'M4,5']);
    expect(lines[1]!.match(/C/g)).toHaveLength(3);
  });

  it('draws nothing for a lone point or for series that are all zero', () => {
    expect(stackedBands([10], [[4]], 10)).toEqual([{ area: '', line: '' }]);
    expect(stackedBands([0, 1], [[0, 0]], 10)[0]!.line).toBe('');
  });
});

describe('stepIndex', () => {
  it('steps, jumps and stops at the ends', () => {
    expect(stepIndex('ArrowRight', null, 5)).toBe(0);
    expect(stepIndex('ArrowLeft', null, 5)).toBe(4);
    expect(stepIndex('ArrowRight', 4, 5)).toBe(4);
    expect(stepIndex('ArrowLeft', 0, 5)).toBe(0);
    expect(stepIndex('Home', 3, 5)).toBe(0);
    expect(stepIndex('End', 1, 5)).toBe(4);
    expect(stepIndex('a', 1, 5)).toBeNull();
    expect(stepIndex('ArrowRight', null, 0)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// Markup
// ---------------------------------------------------------------------------------------------

const SERIES = [
  { id: 'figma', label: 'Figma', color: 'var(--sp-series-1)' },
  { id: 'blender', label: 'Blender', color: 'var(--sp-series-3)' },
  { id: 'other-apps', label: 'Other apps', color: 'var(--sp-series-other)' },
];

function days(count: number, values: (index: number) => number[] = () => [2 * HOUR, HOUR, HOUR]) {
  return Array.from({ length: count }, (_, index) => ({
    key: `day-${index}`,
    label: `L${index}`,
    title: `Day ${index}`,
    values: values(index),
  }));
}

function render(props: Partial<StackedAreaChartProps> = {}): string {
  return renderToStaticMarkup(
    createElement(StackedAreaChart, {
      series: SERIES,
      data: days(7),
      formatValue: (value: number) => `${value / HOUR}h`,
      width: 700,
      'aria-label': 'Active time per day',
      ...props,
    }),
  );
}

const texts = (html: string, className: string) =>
  [...html.matchAll(new RegExp(`<text class="${className}"[^>]*>([^<]*)</text>`, 'g'))].map((match) => match[1]);

describe('StackedAreaChart', () => {
  it('is one labelled, focusable group whose drawing is hidden from assistive technology', () => {
    const html = render();
    expect(html).toContain('role="group" aria-label="Active time per day. Use the arrow keys to step through the points." tabindex="0"');
    expect(html).toMatch(/<svg [^>]*aria-hidden="true"/);
    expect(html).toContain('<span class="sp-visually-hidden" aria-live="polite"></span>');
    expect(html).toContain('style="height:250px"');
  });

  it('stacks the series in the order given, each filled by a gradient of its own colour', () => {
    const html = render();
    expect([...html.matchAll(/<g data-series="([^"]*)" style="--c:([^"]*)"/g)].map((match) => [match[1], match[2]])).toEqual(
      SERIES.map((series) => [series.id, series.color]),
    );
    const gradients = [...html.matchAll(/<linearGradient id="([^"]*)"[^>]*>(.*?)<\/linearGradient>/g)];
    expect(gradients).toHaveLength(3);
    gradients.forEach((gradient, index) => {
      expect(gradient[2]).toContain(`<stop offset="5%" style="stop-color:${SERIES[index]!.color}" stop-opacity="0.8">`);
      expect(gradient[2]).toContain(`<stop offset="95%" style="stop-color:${SERIES[index]!.color}" stop-opacity="0.1">`);
      expect(html).toContain(`fill="url(#${gradient[1]})"`);
    });
    expect(html.match(/class="sp-area__line"/g)).toHaveLength(3);
  });

  it('names every series in a legend below, in stacking order', () => {
    const legend = /<ul class="sp-legend"[^>]*>(.*?)<\/ul>/.exec(render())?.[1] ?? '';
    expect([...legend.matchAll(/<span class="sp-truncate">([^<]*)</g)].map((match) => match[1])).toEqual(['Figma', 'Blender', 'Other apps']);
  });

  it('scales to the largest total, with duration labels and horizontal grid lines only', () => {
    const html = render();
    expect(texts(html, 'sp-area__ylabel')).toEqual(['0', '1h', '2h', '3h', '4h']);
    const lines = [...html.matchAll(/<line [^>]*y1="([^"]*)" y2="([^"]*)"/g)];
    expect(lines).toHaveLength(5);
    for (const line of lines) expect(line[1]).toBe(line[2]);
    // The total touches the top and nothing goes above it.
    expect(html).toContain('d="M44,0 ');
    expect(html).not.toMatch(/[ ,]-\d/);
  });

  it('thins the x labels to a minimum gap and always keeps the last day', () => {
    expect(texts(render(), 'sp-area__xlabel')).toEqual(['L0', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6']);
    const quarter = texts(render({ data: days(90) }), 'sp-area__xlabel');
    expect(quarter.length).toBeLessThanOrEqual(11);
    expect(quarter[quarter.length - 1]).toBe('L89');
    expect(texts(render({ data: days(90), width: 90 }), 'sp-area__xlabel')).toEqual(['L89']);
    // The last label ends at the edge instead of running past it.
    expect(/<text class="sp-area__xlabel"[^>]*text-anchor="end">L6</.test(render())).toBe(true);
  });

  it('shows no dots or tooltip until a day is active, and never a cursor line', () => {
    const html = render();
    expect(html).not.toContain('sp-area__dot');
    expect(html).not.toContain('sp-chart-tip');
    expect(html).not.toContain('crosshair');
  });

  it('shows a lone day as dots on the series with time', () => {
    const html = render({ data: days(1, () => [HOUR, 0, HOUR]) });
    expect([...html.matchAll(/<circle class="sp-area__dot" cx="([^"]*)"[^>]*style="--c:([^"]*)"/g)].map((match) => [match[1], match[2]])).toEqual([
      ['372', 'var(--sp-series-1)'],
      ['372', 'var(--sp-series-other)'],
    ]);
    expect(html).not.toContain('<path');
  });

  it('draws days without any time as a plain baseline', () => {
    const html = render({ data: days(5, () => [0, 0, 0]) });
    expect(html).not.toContain('sp-area__line');
    expect(texts(html, 'sp-area__ylabel')).toEqual(['0', '1h']);
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
  });

  it('keeps bad values out of the drawing', () => {
    const html = render({ data: days(4, (index) => (index === 1 ? [Number.NaN, -HOUR] : [HOUR, HOUR, HOUR])) });
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
  });

  it('keeps an empty frame without data: no marks, legend or focus stop', () => {
    const html = render({ data: [], series: [] });
    expect(html).toContain('data-empty="true" role="group" aria-label="Active time per day"');
    expect(html).not.toContain('tabindex');
    expect(html).not.toContain('<path');
    expect(html).not.toContain('sp-legend');
    expect(texts(html, 'sp-area__ylabel')).toEqual(['0', '1h']);
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
  });

  it('dims while refreshing and changes nothing else', () => {
    expect(render({ stale: true }).replace(' data-stale="true"', '')).toBe(render());
  });

  it('holds its place before its width is known', () => {
    const html = render({ width: undefined });
    expect(html).not.toContain('<svg');
    expect(html).toContain('style="height:250px"');
    expect(html).toContain('sp-legend');
  });
});

describe('ChartTooltip with a total', () => {
  it('lists the parts by dot and name, then the total', () => {
    const html = renderToStaticMarkup(
      createElement(ChartTooltip, {
        anchor: { x: 0, y: 0 },
        content: {
          title: 'Fri 4 Dec',
          rows: [{ id: 'figma', label: 'Figma', value: '2h', color: 'var(--sp-series-1)' }],
          total: { id: 'total', label: 'Total', value: '2h' },
        },
      }),
    );
    expect(html).toContain('sp-chart-tip__parts');
    expect(html.match(/sp-swatch--dot/g)).toHaveLength(1);
    expect(html.indexOf('Figma')).toBeLessThan(html.indexOf('Total'));
  });
});
