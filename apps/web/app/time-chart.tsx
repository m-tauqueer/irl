"use client";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { formatCount, formatSigned, formatUtc } from "../lib/format";
import { niceTicks, place, runs, tickText, timeTicks, type ChartPoint } from "../lib/series";

const PAD = { left: 58, right: 14, top: 14, bottom: 30 };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function tickLabel(at: number, spanMs: number): string {
  const date = new Date(at);
  const day = `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
  const time = `${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")}`;
  return spanMs > 4 * 86_400_000 ? day : date.getUTCHours() === 0 && date.getUTCMinutes() === 0 ? day : time;
}

/**
 * Stored observations on a true time axis. It is a slider over observations, the pattern screen readers pass arrow
 * keys to, and its value text is the observation. Pointer or arrow keys read one observation at a time; the page also
 * lists the same values in a table. Lines join neighbouring exact values only and are not measurements.
 */
export function TimeChart({ points, name, zeroBase = false, table = "The table below lists the same values.", signed = false, shown }: { /** Values are changes: show their sign. */ signed?: boolean; /** Replaces the "n exact" key. */ shown?: string; points: ChartPoint[]; name: string; /** Start the value axis at 0. */ zeroBase?: boolean; /** Where the same values are listed. */ table?: string }) {
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(760);
  const [active, setActive] = useState<number | null>(null);
  const hint = useId();
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => setWidth(Math.max(260, Math.round(element.clientWidth)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const height = width < 520 ? 220 : 280;
  const plot = { width: width - PAD.left - PAD.right, height: height - PAD.top - PAD.bottom };
  const chart = useMemo(() => {
    const values = points.filter((point) => point.value !== null).map((point) => Number(point.value));
    const times = points.map((point) => Date.parse(point.at));
    const low = zeroBase ? Math.min(0, ...values) : Math.min(...values), high = Math.max(...values, zeroBase ? 1 : -Infinity);
    const ticks = values.length ? niceTicks(low, high) : [];
    const domain = { from: Math.min(...times), to: Math.max(...times), low: ticks[0] ?? 0, high: ticks.at(-1) ?? 1 };
    if (domain.low === domain.high) { domain.low -= 1; domain.high += 1; }
    const placed = place(points, plot, domain);
    return { ticks, domain, placed, lines: runs(placed) };
  }, [points, plot.width, plot.height, zeroBase]);
  if (points.length === 0) return null;

  const { placed, domain } = chart;
  const step = (chart.ticks[1] ?? 1) - (chart.ticks[0] ?? 0);
  const gaps = placed.filter((point) => point.gapBefore).length;
  const span = domain.to - domain.from;
  const xTicks = span === 0 ? [domain.from] : timeTicks(domain.from, domain.to, Math.max(3, Math.floor(plot.width / 85)));
  const current = active === null ? null : placed[active] ?? null;
  const words = (point: ChartPoint) => point.value !== null ? (signed ? formatSigned : formatCount)(point.value) : point.approximate ? `About ${point.approximate}` : "No value";
  const sentence = (point: ChartPoint) => [`${words(point)} at ${formatUtc(point.at)}`, point.value === null ? point.approximate ? "not plotted as a value" : point.missing : null, point.corrected, point.note].filter(Boolean).join(". ");
  const dense = placed.length > 70;
  function near(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width) * width - PAD.left;
    let best = 0;
    placed.forEach((point, index) => { if (Math.abs(point.x - x) < Math.abs(placed[best]!.x - x)) best = index; });
    setActive(best);
  }
  function key(event: KeyboardEvent) {
    const last = placed.length - 1;
    const next = { ArrowRight: Math.min(last, (active ?? -1) + 1), ArrowLeft: Math.max(0, (active ?? last + 1) - 1), Home: 0, End: last }[event.key];
    if (event.key === "Escape") setActive(null);
    if (next === undefined) return;
    event.preventDefault();
    setActive(next);
  }
  const exact = placed.filter((point) => point.value !== null);
  const missing = placed.filter((point) => point.value === null && !point.approximate).length;
  const approximate = placed.filter((point) => point.value === null && point.approximate).length;
  const corrected = placed.filter((point) => point.corrected && point.value !== null).length;
  const tipSide = current && current.x > plot.width / 2;
  return <div className="chart stack-tight">
    <div ref={root} className="chart-plot" tabIndex={0} role="slider" aria-orientation="horizontal" aria-valuemin={1} aria-valuemax={placed.length} aria-valuenow={(active ?? placed.length - 1) + 1} aria-valuetext={sentence(placed[active ?? placed.length - 1]!)} aria-label={`${name}: ${placed.length} reading${placed.length === 1 ? "" : "s"} from ${formatUtc(placed[0]!.at)} to ${formatUtc(placed.at(-1)!.at)}`} aria-describedby={hint}
      onPointerMove={near} onPointerDown={near} onPointerLeave={(event) => { if (event.pointerType === "mouse") setActive(null); }} onKeyDown={key} onBlur={() => setActive(null)}>
      <svg viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        <g transform={`translate(${PAD.left} ${PAD.top})`}>
          {chart.ticks.map((tick) => { const y = plot.height - ((tick - domain.low) / (domain.high - domain.low)) * plot.height; return <g key={tick}><line className="grid" x1={0} x2={plot.width} y1={y} y2={y} /><text x={-10} y={y + 4} textAnchor="end">{tickText(tick, step)}</text></g>; })}
          {xTicks.map((tick) => { const x = span === 0 ? plot.width / 2 : ((tick - domain.from) / span) * plot.width; return <text key={tick} x={x} y={plot.height + 22} textAnchor={x < 24 ? "start" : x > plot.width - 24 ? "end" : "middle"}>{tickLabel(tick, span)}</text>; })}
          {current && <line className="cursor" x1={current.x} x2={current.x} y1={0} y2={plot.height} />}
          {chart.lines.map((run) => run.length > 1 && <polyline key={run[0]!.at} className="series" points={run.map((point) => `${point.x},${point.y}`).join(" ")} />)}
          {placed.map((point, index) => point.y === null
            ? <line key={index} className={point.approximate ? "event event-approx" : "event"} x1={point.x} x2={point.x} y1={plot.height - 16} y2={plot.height} />
            : (!dense || point.corrected || index === active) && <circle key={index} className={point.corrected ? "dot-corrected" : "dot"} cx={point.x} cy={point.y} r={index === active ? 6 : 4.5} />)}
        </g>
      </svg>
      {current && <div className="chart-tip" style={tipSide ? { right: width - PAD.left - current.x + 12 } : { left: PAD.left + current.x + 12 }}>
        <strong className="num">{words(current)}</strong>
        <span>{formatUtc(current.at)}</span>
        {current.value === null && <span className="muted">{current.approximate ? "Approximate, so it is not plotted as a value" : current.missing}</span>}
        {current.corrected && <span className="muted">{current.corrected}</span>}
        {current.note && <span className="muted">{current.note}</span>}
      </div>}
    </div>
    <p className="sr-only" id={hint}>Use the arrow keys to read each value. {table}</p>
    <ul className="chart-key">
      {exact.length > 0 && <li><svg width="14" height="14" aria-hidden="true"><circle className="dot" cx="7" cy="7" r="5" /></svg>{shown ?? `${exact.length} exact`}</li>}
      {corrected > 0 && <li><svg width="14" height="14" aria-hidden="true"><circle className="dot-corrected" cx="7" cy="7" r="4.5" /></svg>{corrected} of them corrected</li>}
      {approximate > 0 && <li><svg width="14" height="14" aria-hidden="true"><line className="event event-approx" x1="7" x2="7" y1="0" y2="14" /></svg>{approximate} approximate, not plotted as a value</li>}
      {missing > 0 && <li><svg width="14" height="14" aria-hidden="true"><line className="event" x1="7" x2="7" y1="0" y2="14" /></svg>{missing} without a value</li>}
      {gaps > 0 && <li>{gaps} collection gap{gaps === 1 ? "" : "s"}, left open in the line</li>}
      <li>Times are UTC. Lines join stored values; nothing was measured between them.{!zeroBase && domain.low > 0 && " The value axis does not start at 0."}</li>
    </ul>
  </div>;
}
