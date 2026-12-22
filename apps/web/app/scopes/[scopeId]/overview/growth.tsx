import type { Basis, GrowthSeries, Metric, Overview, SinceFirstMetric, WindowMetric } from "../../../../lib/analytics";
import { counted, formatCount, formatSigned, formatDay, reasonCounts } from "../../../../lib/format";
import { metricLabel } from "../../../../lib/instagram";
import { PLATFORM_LABEL } from "../../../../lib/health";
import { TimeChart } from "../../../time-chart";
import { Card, Stat, Time } from "../../../ui";

export const platformName = (platform: string): string => PLATFORM_LABEL[platform] ?? platform;
const span = (range: { min: string | null; max: string | null }): string => {
  if (!range.min || !range.max) return "";
  const from = formatDay(range.min), to = formatDay(range.max);
  return from === to ? from : `${from} to ${to}`;
};
/** "Replies and reposts: only one reading." One line for the counts that have no figure. */
function NotMeasured({ platform, metrics }: { platform: string; metrics: Array<{ metric: Metric; netChange: string | null; reason: string | null }> }) {
  const missing = metrics.filter((item) => item.netChange === null);
  return missing.length === 0 ? null : <p className="muted small">Not measured: {missing.map((item) => metricLabel(platform, item.metric).toLowerCase()).join(", ")}.</p>;
}
function LeftOut({ platform, metrics, note }: { note?: string; platform: string; metrics: Array<{ metric: Metric; excluded: Record<string, number>; when?: string }> }) {
  const rows = metrics.filter((item) => reasonCounts(item.excluded) || item.when);
  return rows.length === 0 ? null : <details className="more"><summary>Which posts are counted</summary>
    {note && <p className="muted small">{note}</p>}<dl className="facts">{rows.map((item) => <div key={item.metric}><dt>{metricLabel(platform, item.metric)}</dt><dd>{item.when}{item.when && reasonCounts(item.excluded) && <br />}{reasonCounts(item.excluded) && `Left out: ${reasonCounts(item.excluded)}`}</dd></div>)}</dl></details>;
}

const has = (metrics: Array<{ netChange: string | null }>): boolean => metrics.some((item) => item.netChange !== null);
const notMeasurable = (from: string): string => `no post was read both before ${formatDay(from)} and after it by the same source`;

function Strict({ platform, title, metrics, from }: { platform: string; title: string; metrics: WindowMetric[]; from: string }) {
  const measured = metrics.filter((item) => item.netChange !== null);
  return <Card title={title}>
    {measured.length === 0 ? <p className="muted">Not measurable: {notMeasurable(from)}. A second reading of the same post makes growth measurable.</p>
      : <><div className="stats stats-tight">{measured.map((item) => <Stat key={item.metric} label={metricLabel(platform, item.metric)} value={formatSigned(item.netChange!)} note={`${counted(item.postsWithChange, "post")}${item.postsDecreased ? `, ${item.postsDecreased} went down` : ""}`} />)}</div>
        <NotMeasured platform={platform} metrics={metrics} />
        <p className="muted small">Posts already read before the range: last count in it minus the count at its start.</p></>}
    <LeftOut platform={platform} metrics={metrics} />
  </Card>;
}

function SinceFirst({ platform, title, metrics, strict }: { platform: string; title: string; metrics: SinceFirstMetric[]; /** Why there is no change over the range, when there is none. */ strict: string | null }) {
  const measured = metrics.filter((item) => item.netChange !== null);
  const most = measured.reduce((left, right) => right.postsWithChange > left.postsWithChange ? right : left);
  return <Card title={title}>
    <div className="stats stats-tight">{measured.map((item) => <Stat key={item.metric} label={metricLabel(platform, item.metric)} value={formatSigned(item.netChange!)} note={`${counted(item.postsWithChange, "post")}${item.postsDecreased ? `, ${item.postsDecreased} went down` : ""}`} />)}</div>
    <NotMeasured platform={platform} metrics={metrics} />
    <p className="muted small">Posts first read in the range: last count minus first. First readings {span(most.firstObservedRange)}, last {span(most.lastObservedRange)}.{!strict && " These posts are not in the change over the range."}</p>
    {strict && <p className="muted small">Change over the range: {strict}.</p>}
    <LeftOut platform={platform} note="What a post had before its first reading is not known, so it is not included." metrics={metrics.map((item) => ({ ...item, ...(item.netChange === null ? {} : { when: `${counted(item.postsWithChange, "post")}, first read ${span(item.firstObservedRange)}, last read ${span(item.lastObservedRange)}` }) }))} />
  </Card>;
}

/** What grew, first over the range and then since first reading. The two never share a post and are never added. */
export function Growth({ overview }: { overview: Overview }) {
  const shown = overview.windowChange.map((group, index) => ({ platform: group.platform, strict: group, first: overview.growthSinceFirst[index]! })).filter((item) => item.strict.posts > 0).sort((left, right) => right.strict.posts - left.strict.posts);
  if (shown.length === 0) return <Card title="What grew"><p className="muted">No counts were read in this range, so nothing can be measured. Choose a longer range, or update the counts.</p></Card>;
  const cards = shown.flatMap(({ platform, strict, first }) => {
    const on = shown.length > 1 ? ` on ${platformName(platform)}` : "";
    const measured = has(strict.metrics), since = has(first.metrics);
    return [
      ...(measured || !since ? [<Strict key={`${platform}-range`} platform={platform} title={`Change over the range${on}`} metrics={strict.metrics} from={overview.window.from} />] : []),
      ...(since ? [<SinceFirst key={`${platform}-first`} platform={platform} title={`Growth since first reading${on}`} metrics={first.metrics} strict={measured ? null : `not measurable, because ${notMeasurable(overview.window.from)}`} />] : []),
    ];
  });
  return <div className={cards.length > 1 ? "grid-cards" : "stack"}>{cards}</div>;
}

const BASIS: Record<Basis, string> = { window: "over the range", sinceFirst: "since first reading" };
export function GrowthChart({ overview, series, link }: { overview: Overview; series: GrowthSeries; link: (choice: { platform: string; metric: Metric; basis: Basis }) => string }) {
  const choices = (["window", "sinceFirst"] as const).flatMap((basis) => overview[basis === "window" ? "windowChange" : "growthSinceFirst"].flatMap((group) => group.metrics.filter((item) => item.netChange !== null).map((item) => ({ platform: group.platform, metric: item.metric, basis }))));
  const several = new Set(choices.map((item) => item.platform)).size > 1;
  const metrics = choices.filter((item) => item.platform === series.platform && item.basis === series.basis);
  // The other views keep the metric when they have it.
  const views = [...new Map(choices.map((item) => [`${item.platform}|${item.basis}`, item])).values()].map((item) => choices.find((other) => other.platform === item.platform && other.basis === item.basis && other.metric === series.metric) ?? item);
  const label = metricLabel(series.platform, series.metric);
  return <Card title={`${label} gained ${BASIS[series.basis]}`} aside={<span className="muted small">{several ? `${platformName(series.platform)}, ` : ""}{counted(series.posts, "post")}</span>} id="growth">
    {views.length > 1 && <nav className="segments" aria-label="Posts in the chart">{views.map((item) => <a key={`${item.platform}|${item.basis}`} href={link(item)} aria-current={item.platform === series.platform && item.basis === series.basis ? "true" : undefined}>{several ? `${platformName(item.platform)}: ` : ""}{item.basis === "window" ? "Over the range" : "Since first reading"}</a>)}</nav>}
    {metrics.length > 1 && <nav className="segments" aria-label="Count in the chart">{metrics.map((item) => <a key={item.metric} href={link(item)} aria-current={item.metric === series.metric ? "true" : undefined}>{metricLabel(item.platform, item.metric)}</a>)}</nav>}
    <TimeChart name={`${label} gained`} zeroBase signed points={series.points.map((point) => ({ at: point.at, value: point.change }))} table="The table under the chart lists the same values."
      shown={series.points.length < series.readingTimes ? `${series.points.length} of ${formatCount(series.readingTimes)} reading times` : counted(series.readingTimes, "reading time")} />
    <details className="more"><summary>The same values as a table</summary><div className="table-wrap" tabIndex={0} role="region" aria-label={`${label} gained`}><table className="table"><thead><tr><th scope="col">Read</th><th scope="col" className="right">Gained so far</th></tr></thead>
      <tbody>{series.points.toReversed().map((point) => <tr key={point.at}><td><Time at={point.at} /></td><td className="right">{formatSigned(point.change)}</td></tr>)}</tbody></table></div></details>
  </Card>;
}
