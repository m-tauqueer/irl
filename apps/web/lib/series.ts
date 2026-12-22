/** Chart geometry with no React, so the rules about time, gaps and missing values can be tested. */
export interface ChartPoint { at: string; value: string | null; /** Plain words for the tooltip when there is no exact value. */ missing?: string; approximate?: string; corrected?: string; segment?: string; note?: string; /** Collection paused for more than twice its target cadence before this observation. */ gapBefore?: boolean }
export interface Placed extends ChartPoint { x: number; y: number | null }

/** Position by stored time: two observations 1 h apart sit 24 times closer than two a day apart. */
export function place(points: ChartPoint[], box: { width: number; height: number }, domain: { from: number; to: number; low: number; high: number }): Placed[] {
  const span = domain.to - domain.from, rise = domain.high - domain.low;
  return points.map((point) => ({
    ...point,
    x: span === 0 ? box.width / 2 : ((Date.parse(point.at) - domain.from) / span) * box.width,
    y: point.value === null ? null : rise === 0 ? box.height / 2 : box.height - ((Number(point.value) - domain.low) / rise) * box.height,
  }));
}

/** Lines join neighbouring exact observations from one source. A missing or approximate one, a new source or a collection gap breaks the line. */
export function runs(points: Placed[]): Placed[][] {
  const result: Placed[][] = [];
  let current: Placed[] = [];
  for (const point of points) {
    const last = current.at(-1);
    if (point.y === null) { if (current.length) result.push(current); current = []; continue; }
    if (last && (last.segment !== point.segment || point.gapBefore)) { result.push(current); current = []; }
    current.push(point);
  }
  if (current.length) result.push(current);
  return result;
}

export function niceTicks(low: number, high: number, count = 4): number[] {
  if (high <= low) return [low];
  const raw = (high - low) / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((size) => size >= raw && Number.isInteger(size)) ?? Math.ceil(raw));
  const ticks = [];
  const first = Math.floor(low / step);
  for (let index = first; index < first + 12; index += 1) { ticks.push(index * step); if (index * step >= high) break; }
  return ticks;
}

/** Short axis labels with enough decimals to tell neighbouring ticks apart. */
export function tickText(value: number, step: number): string {
  // Above a thousand trillion no short unit is common, so the power of ten is written out.
  if (Math.abs(value) >= 1e15) {
    const power = Math.floor(Math.log10(Math.abs(value)));
    return `${Number((value / 10 ** power).toFixed(2))}×10${[...String(power)].map((digit) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(digit)]).join("")}`;
  }
  for (const [size, unit] of [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]] as const) if (Math.abs(value) >= size) return `${Number((value / size).toFixed(Math.min(12, Math.max(0, Math.ceil(Math.log10(size / Math.max(step, 1)))) + 1)))}${unit}`;
  return String(value);
}

const STEPS = [5, 15, 30, 60, 180, 360, 720, 1440, 2880, 4320, 5760, 10_080, 20_160, 43_200, 86_400].map((minutes) => minutes * 60_000);
export function timeTicks(from: number, to: number, count: number): number[] {
  const step = STEPS.find((size) => (to - from) / size <= count) ?? STEPS.at(-1)!;
  const ticks = [];
  for (let value = Math.ceil(from / step) * step; value <= to; value += step) ticks.push(value);
  return ticks;
}
