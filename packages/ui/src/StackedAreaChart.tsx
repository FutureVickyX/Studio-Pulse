import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import {
  AreaReadout,
  AXIS_BOTTOM,
  AXIS_LEFT,
  ChartTooltip,
  coord,
  DOT_RADIUS,
  Legend,
  stepIndex,
  useChartTooltip,
  useChartWidth,
} from './charts';
import type { ChartTooltipContent, TooltipAnchor } from './charts';
import { durationTicks, formatAxisDuration } from './scales';
import { TOTAL_COLOR } from './seriesColors';

/*
 * Several series stacked over ordered buckets, after shadcn's interactive area chart: smooth bands
 * under a solid line each, horizontal grid only, and a dot per series (no crosshair) on the active
 * point. Colour follows the caller's entities; neighbours in a stack can be any two slots, so the
 * readout lists the series in the order they are stacked and identity never rests on colour alone.
 */

// ---------------------------------------------------------------------------------------------
// Geometry (pure). Heights are measured up from the baseline, in px.
// ---------------------------------------------------------------------------------------------

/** The top of every series at every point: `tops[series][point]`. Negative and bad values count as 0. */
export function stackTops(points: ReadonlyArray<ReadonlyArray<number>>, seriesCount: number): number[][] {
  const tops = Array.from({ length: seriesCount }, () => new Array<number>(points.length).fill(0));
  points.forEach((values, index) => {
    let sum = 0;
    tops.forEach((top, series) => {
      sum += amount(values[series]);
      top[index] = sum;
    });
  });
  return tops;
}

function amount(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Slope of the straight line from point `index` to the next. */
function secant(xs: readonly number[], ys: readonly number[], index: number): number {
  const run = xs[index + 1]! - xs[index]!;
  return run > 0 ? (ys[index + 1]! - ys[index]!) / run : 0;
}

/**
 * The slope of a monotone cubic at each point (Steffen's method, as d3's curveMonotoneX): 0 at every
 * peak, trough and flat stretch, so the curve never leaves the range of the two values it joins.
 */
export function monotoneSlopes(xs: readonly number[], ys: readonly number[]): number[] {
  const last = xs.length - 1;
  if (last < 1) return xs.map(() => 0);
  const slopes = xs.map((_, index) => {
    if (index === 0 || index === last) return 0;
    const before = secant(xs, ys, index - 1);
    const after = secant(xs, ys, index);
    const runBefore = xs[index]! - xs[index - 1]!;
    const runAfter = xs[index + 1]! - xs[index]!;
    const parabola = (before * runAfter + after * runBefore) / (runBefore + runAfter || 1);
    return (Math.sign(before) + Math.sign(after)) * Math.min(Math.abs(before), Math.abs(after), Math.abs(parabola) / 2);
  });
  // The ends carry on from their neighbour's slope; two points make a straight line.
  const first = secant(xs, ys, 0);
  const final = secant(xs, ys, last - 1);
  slopes[0] = last === 1 ? first : (3 * first - slopes[1]!) / 2;
  slopes[last] = last === 1 ? final : (3 * final - slopes[last - 1]!) / 2;
  return slopes;
}

/** The steepest slope at a point that keeps the curve between its values on both sides (signed). */
function steepest(xs: readonly number[], ys: readonly number[], index: number): number {
  const last = xs.length - 1;
  const before = secant(xs, ys, index === 0 ? 0 : index - 1);
  const after = secant(xs, ys, index === last ? last - 1 : index);
  if (before * after <= 0) return 0;
  return 3 * Math.sign(before) * Math.min(Math.abs(before), Math.abs(after));
}

/**
 * Slopes for a whole stack. Monotone curves through ordered points can still cross between them
 * (two tops that meet at a point leave it at different angles), so each top's slope is moved as
 * little as needed, from the bottom up, until a band's thickness cannot run out within the
 * neighbouring thirds: that orders the tops' Bézier control points, and so the curves. Every top
 * stays monotone; an all-flat stack always fits, so there is always a solution.
 */
export function stackSlopes(xs: readonly number[], tops: ReadonlyArray<readonly number[]>): number[][] {
  const slopes = tops.map((top) => monotoneSlopes(xs, top));
  if (xs.length < 2) return slopes;
  xs.forEach((x, index) => {
    // How much a band may open (its past third) and close (its next third); the ends have one side only.
    const before = index > 0 ? x - xs[index - 1]! : 0;
    const after = index < xs.length - 1 ? xs[index + 1]! - x : 0;
    const thirds = tops.map((top, series) => 3 * Math.max(0, top[index]! - (tops[series - 1]?.[index] ?? 0)));
    const opening = thirds.map((third) => (before > 0 ? third / before : Number.POSITIVE_INFINITY));
    const closing = thirds.map((third) => (after > 0 ? third / after : Number.POSITIVE_INFINITY));
    const limits = tops.map((top) => steepest(xs, top, index));
    const low = limits.map((limit) => Math.min(0, limit));
    const high = limits.map((limit) => Math.max(0, limit));
    // Narrow each range to slopes the tops above it can still follow…
    for (let series = tops.length - 2; series >= 0; series -= 1) {
      low[series] = Math.max(low[series]!, low[series + 1]! - opening[series + 1]!);
      high[series] = Math.min(high[series]!, high[series + 1]! + closing[series + 1]!);
    }
    // …then settle them one by one, starting from the flat baseline.
    let below = 0;
    slopes.forEach((slope, series) => {
      const from = Math.max(low[series]!, below - closing[series]!);
      const to = Math.min(high[series]!, below + opening[series]!);
      below = Math.min(to, Math.max(from, slope[index]!));
      slope[index] = below;
    });
  });
  return slopes;
}

/** One edge of a band in SVG coordinates. */
interface Edge {
  ys: readonly number[];
  slopes: readonly number[];
}

const at = (xs: readonly number[], edge: Edge, index: number) => `${coord(xs[index]!)},${coord(edge.ys[index]!)}`;

/** The Bézier from one point of an edge to a neighbouring one, in either direction. */
function curve(xs: readonly number[], edge: Edge, from: number, to: number): string {
  const third = (xs[to]! - xs[from]!) / 3;
  const leave = `${coord(xs[from]! + third)},${coord(edge.ys[from]! + third * edge.slopes[from]!)}`;
  const arrive = `${coord(xs[to]! - third)},${coord(edge.ys[to]! - third * edge.slopes[to]!)}`;
  return `C${leave} ${arrive} ${at(xs, edge, to)}`;
}

/** The area between two edges. */
function bandPath(xs: readonly number[], top: Edge, bottom: Edge): string {
  const last = xs.length - 1;
  if (last < 1) return '';
  const parts = [`M${at(xs, top, 0)}`];
  for (let index = 0; index < last; index += 1) parts.push(curve(xs, top, index, index + 1));
  parts.push(`L${at(xs, bottom, last)}`);
  for (let index = last; index > 0; index -= 1) parts.push(curve(xs, bottom, index, index - 1));
  return `${parts.join(' ')} Z`;
}

/** The line along a band's top, only where the band has any height: a zero must not paint over the band below. */
function linePath(xs: readonly number[], top: Edge, drawn: (index: number) => boolean): string {
  const parts: string[] = [];
  let open = false;
  for (let index = 0; index < xs.length - 1; index += 1) {
    const visible = drawn(index) || drawn(index + 1);
    if (visible && !open) parts.push(`M${at(xs, top, index)}`);
    if (visible) parts.push(curve(xs, top, index, index + 1));
    open = visible;
  }
  return parts.join(' ');
}

export interface StackedBand {
  /** The filled area, closed. Empty with fewer than two points. */
  area: string;
  /** The line along its top. */
  line: string;
}

/** SVG paths for a stack. `tops` are heights above the baseline, which sits at y = `baseline`. */
export function stackedBands(xs: readonly number[], tops: ReadonlyArray<readonly number[]>, baseline: number): StackedBand[] {
  const slopes = stackSlopes(xs, tops);
  const edges = tops.map<Edge>((top, series) => ({
    ys: top.map((height) => baseline - height),
    slopes: slopes[series]!.map((slope) => -slope),
  }));
  const floor: Edge = { ys: xs.map(() => baseline), slopes: xs.map(() => 0) };
  return edges.map((edge, series) => {
    const bottom = edges[series - 1] ?? floor;
    return {
      area: bandPath(xs, edge, bottom),
      line: linePath(xs, edge, (index) => edge.ys[index]! < bottom.ys[index]!),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------------------------

export interface StackedAreaSeries {
  id: string;
  label: string;
  color: string;
}

export interface StackedAreaDatum {
  key: string;
  /** Short x-axis label; labels are thinned to fit the width, always keeping the last. */
  label: string;
  /** Heading of the point's readout. */
  title: string;
  /** One value per series, in the order of `series`. */
  values: ReadonlyArray<number>;
}

export interface StackedAreaChartProps {
  /** Bottom of the stack first. */
  series: ReadonlyArray<StackedAreaSeries>;
  /** One point per bucket, in x order. */
  data: ReadonlyArray<StackedAreaDatum>;
  /** Values in the readout. */
  formatValue: (value: number) => string;
  /** Y gridline values, ascending; the last one is the scale maximum. Default: `durationTicks` of the largest total. */
  yTicks?: ReadonlyArray<number>;
  /** Y-axis labels. Default: `formatAxisDuration`. */
  formatTick?: (value: number) => string;
  /** Plot height in px (the x-axis band is added below it). */
  height?: number;
  /** A fixed width in px instead of filling the container. */
  width?: number;
  'aria-label': string;
  /** Data is being refreshed: keep the frame, dim the marks. */
  stale?: boolean;
}

/** Room for one x label ("24 Dec") and the gap to the next. */
const LABEL_PITCH = 64;
const LABEL_HALF = 18;

export function StackedAreaChart({
  series,
  data,
  formatValue,
  yTicks,
  formatTick = formatAxisDuration,
  height = 228,
  width: fixedWidth,
  stale = false,
  'aria-label': ariaLabel,
}: StackedAreaChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const width = useChartWidth(containerRef, fixedWidth);
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const [focusAnchor, setFocusAnchor] = useState<TooltipAnchor | null>(null);
  const tip = useChartTooltip<number>();
  const gradientId = `sp-stack-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;

  useEffect(() => {
    if (focusIndex !== null && focusIndex >= data.length) setFocusIndex(data.length ? data.length - 1 : null);
  }, [data.length, focusIndex]);

  const sums = useMemo(() => stackTops(data.map((datum) => datum.values), series.length), [data, series.length]);
  const totals = useMemo(() => sums[sums.length - 1] ?? data.map(() => 0), [sums, data]);
  const ticks = useMemo(() => yTicks ?? durationTicks(Math.max(0, ...totals)), [yTicks, totals]);

  const empty = data.length === 0;
  const max = Math.max(1, ticks[ticks.length - 1] ?? 1);
  const last = data.length - 1;
  const plotWidth = Math.max(0, width - AXIS_LEFT);
  const labelEvery = Math.max(1, Math.ceil((LABEL_PITCH * last) / Math.max(1, plotWidth)));
  const totalHeight = height + AXIS_BOTTOM;

  /** Edge to edge: the first point on the axis, the last on the right edge, a lone point in the middle. */
  const xs = useMemo(
    () => data.map((_, index) => AXIS_LEFT + (last === 0 ? plotWidth / 2 : (plotWidth * index) / last)),
    [data, last, plotWidth],
  );
  const tops = useMemo(() => sums.map((top) => top.map((sum) => (Math.min(sum, max) / max) * height)), [sums, max, height]);
  const bands = useMemo(() => stackedBands(xs, tops, height), [xs, tops, height]);
  const y = (value: number) => height - (Math.min(Math.max(0, value), max) / max) * height;

  const readouts = useMemo<ChartTooltipContent[]>(
    () =>
      data.map((datum, index) => ({
        title: datum.title,
        // Top of the stack first, as it is drawn.
        rows: series
          .map((item, position) => ({ item, value: amount(datum.values[position]) }))
          .filter(({ value }) => value > 0)
          .reverse()
          .map(({ item, value }) => ({ id: item.id, label: item.label, value: formatValue(value), color: item.color })),
        total: { id: 'total', label: 'Total', value: formatValue(totals[index] ?? 0) },
      })),
    [data, series, totals, formatValue],
  );

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      setFocusIndex(null);
      setFocusAnchor(null);
      return;
    }
    const next = stepIndex(event.key, focusIndex, data.length);
    if (next === null) return;
    event.preventDefault();
    tip.clear();
    setFocusIndex(next);
    const rect = containerRef.current?.getBoundingClientRect();
    // Anchor the keyboard readout at the top of the focused point's stack.
    if (rect) setFocusAnchor({ x: rect.left + (xs[next] ?? 0), y: rect.top + y(totals[next] ?? 0) });
  }

  /** The point nearest to the pointer. */
  function indexAt(event: ReactPointerEvent<SVGRectElement>): number | null {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || empty) return null;
    return Math.min(last, Math.max(0, Math.round(((event.clientX - rect.left) / rect.width) * last)));
  }

  const pointerIndex = tip.active?.key ?? null;
  const activeIndex = pointerIndex ?? focusIndex;
  const anchor = tip.active?.anchor ?? (focusIndex !== null ? focusAnchor : null);
  const activeReadout = activeIndex !== null ? readouts[activeIndex] : undefined;
  const focusedReadout = focusIndex !== null ? readouts[focusIndex] : undefined;
  // A lone point has no line to show it, so it keeps its dots.
  const markedIndex = activeReadout ? activeIndex : data.length === 1 ? 0 : null;

  return (
    <div className="sp-stack">
      <div
        ref={containerRef}
        className="sp-area"
        data-stale={stale || undefined}
        data-empty={empty || undefined}
        role="group"
        aria-label={empty ? ariaLabel : `${ariaLabel}. Use the arrow keys to step through the points.`}
        tabIndex={empty ? undefined : 0}
        onKeyDown={onKeyDown}
        onBlur={() => {
          setFocusIndex(null);
          setFocusAnchor(null);
          tip.clear();
        }}
        style={{ height: totalHeight }}
      >
        {width > 0 ? (
          <svg width={width} height={totalHeight} aria-hidden="true">
            <defs>
              {series.map((item, index) => (
                <linearGradient key={item.id} id={`${gradientId}-${index}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" style={{ stopColor: item.color }} stopOpacity={0.8} />
                  <stop offset="95%" style={{ stopColor: item.color }} stopOpacity={0.1} />
                </linearGradient>
              ))}
            </defs>
            {ticks.map((tick) => (
              <g key={tick}>
                <line className="sp-area__grid" x1={AXIS_LEFT} x2={width} y1={y(tick) + 0.5} y2={y(tick) + 0.5} />
                <text className="sp-area__ylabel" x={AXIS_LEFT - 8} y={y(tick)} dy="0.32em" textAnchor="end">
                  {formatTick(tick)}
                </text>
              </g>
            ))}
            {series.map((item, index) => (
              <g key={item.id} data-series={item.id} style={{ '--c': item.color } as CSSProperties}>
                {bands[index]?.area ? <path d={bands[index].area} fill={`url(#${gradientId}-${index})`} /> : null}
                {bands[index]?.line ? <path className="sp-area__line" d={bands[index].line} /> : null}
              </g>
            ))}
            {data.map((datum, index) =>
              (last - index) % labelEvery === 0 ? (
                <text
                  key={datum.key}
                  className="sp-area__xlabel"
                  x={coord(xs[index]!)}
                  y={height + 15}
                  textAnchor={xs[index]! + LABEL_HALF > width ? 'end' : 'middle'}
                >
                  {datum.label}
                </text>
              ) : null,
            )}
            {markedIndex !== null ? (
              <StackDots
                x={coord(xs[markedIndex]!)}
                dots={series
                  .map((item, index) => ({ item, index }))
                  .filter(({ index }) => amount(data[markedIndex]?.values[index]) > 0)
                  .map(({ item, index }) => ({ color: item.color, y: coord(height - tops[index]![markedIndex]!) }))}
                baseline={height}
              />
            ) : null}
            {empty ? null : (
              <rect
                className="sp-area__hit"
                x={AXIS_LEFT}
                y={0}
                width={plotWidth}
                height={height}
                onPointerMove={(event) => {
                  const index = indexAt(event);
                  if (index !== null) tip.showAtPointer(index, event);
                }}
                onPointerLeave={tip.clear}
              />
            )}
          </svg>
        ) : null}
        <span className="sp-visually-hidden" aria-live="polite">
          {focusedReadout ? <AreaReadout content={focusedReadout} /> : null}
        </span>
        <ChartTooltip content={activeReadout ?? null} anchor={anchor ?? null} />
      </div>
      {series.length > 0 ? <Legend items={series} /> : null}
    </div>
  );
}

/** The active point: a dot on every series with a value there, or one neutral dot when nothing has. */
function StackDots({ x, dots, baseline }: { x: number; dots: ReadonlyArray<{ color: string; y: number }>; baseline: number }) {
  const marks = dots.length > 0 ? dots : [{ color: TOTAL_COLOR, y: baseline }];
  return (
    <>
      {marks.map((dot, index) => (
        <circle key={index} className="sp-area__dot" cx={x} cy={dot.y} r={DOT_RADIUS} style={{ '--c': dot.color } as CSSProperties} />
      ))}
    </>
  );
}
