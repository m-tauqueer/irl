import { postName, type Basis, type GrowthSeries, type Metric, type Overview, type SinceFirstMetric, type WindowMetric } from "../../../../lib/analytics";
import { counted, formatCount, formatSigned, formatDay, reasonCounts, reasonText } from "../../../../lib/format";
import { metricLabel } from "../../../../lib/instagram";
import { PLATFORM_LABEL } from "../../../../lib/health";
import { TimeChart } from "../../../time-chart";
import { Card, Notice, Stat, Time } from "../../../ui";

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
function LeftOut({ platform, metrics, note }: { note?: string | undefined; platform: string; metrics: Array<{ metric: Metric; excluded: Record<string, number>; when?: string }> }) {
  const rows = metrics.filter((item) => reasonCounts(item.excluded) || item.when);
  return rows.length === 0 ? null : <details className="more"><summary>Which posts are counted</summary>
    {note && <p className="muted small">{note}</p>}<dl className="facts">{rows.map((item) => <div key={item.metric}><dt>{metricLabel(platform, item.metric)}</dt><dd>{item.when}{item.when && reasonCounts(item.excluded) && <br />}{reasonCounts(item.excluded) && `Left out: ${reasonCounts(item.excluded)}`}</dd></div>)}</dl></details>;
}

const has = (metrics: Array<{ netChange: string | null }>): boolean => metrics.some((item) => item.netChange !== null);
const list = (words: string[]): string => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** Why no post has a change over the range. A count nobody entered is named only when nothing else explains it. */
export function whyNot(metrics: WindowMetric[], from: string): string {
  const codes = [...new Set(metrics.flatMap((item) => Object.keys(item.excluded)))];
  const telling = codes.filter((code) => !/NOT_ENTERED|NOT_RETURNED|DEFINITION_UNAVAILABLE|UNSUPPORTED/.test(code));
  const used = telling.length > 0 ? telling : codes;
  const noStart = used.every((code) => code === "PUBLISHED_IN_WINDOW_NO_START" || code === "NO_START_OBSERVATION");
  return noStart ? `no post was read before ${formatDay(from)}` : used.map((code) => reasonText(code)).join("; ");
}

function Since({ platform, metrics, own }: { platform: string; metrics: SinceFirstMetric[]; /** The card has no change over the range, so this is its figure. */ own: boolean }) {
  const measured = metrics.filter((item) => item.netChange !== null);
  if (measured.length === 0) return null;
  const most = measured.reduce((left, right) => right.postsWithChange > left.postsWithChange ? right : left);
  const when = `First readings ${span(most.firstObservedRange)}, last ${span(most.lastObservedRange)}.`;
  if (!own) return <p className="small"><strong>Apart from that:</strong> {list(measured.map((item) => `${formatSigned(item.netChange!)} ${metricLabel(platform, item.metric).toLowerCase()}`))} since first reading, on {counted(most.postsWithChange, "post")} first read during the range. <span className="muted">{when}</span></p>;
  return <><h3>Since first reading</h3><div className="stats stats-tight">{measured.map((item) => <Stat key={item.metric} label={metricLabel(platform, item.metric)} value={formatSigned(item.netChange!)} note={`${counted(item.postsWithChange, "post")}${item.postsDecreased ? `, ${item.postsDecreased} went down` : ""}`} />)}</div>
    <p className="muted small">Posts first read during the range: last count minus first. {when}</p></>;
}

/** What grew: the change over the range as the figure, and growth since first reading apart from it. They never share a post. */
export function Growth({ overview }: { overview: Overview }) {
  const shown = overview.windowChange.map((group, index) => ({ platform: group.platform, strict: group.metrics, posts: group.posts, first: overview.growthSinceFirst[index]!.metrics })).filter((item) => item.posts > 0).sort((left, right) => right.posts - left.posts);
  if (shown.length === 0) return <Card title="What grew"><p className="muted">No counts were read in this range, so nothing can be measured. Choose a longer range, or update the counts.</p></Card>;
  const cards = shown.map(({ platform, strict, first }) => {
    const measured = strict.filter((item) => item.netChange !== null), since = has(first);
    const late = measured.filter((item) => item.postsStartedLongBefore > 0);
    const worst = late.reduce<WindowMetric | null>((left, right) => !left || right.postsStartedLongBefore > left.postsStartedLongBefore ? right : left, null);
    return <Card key={platform} title={`What grew${shown.length > 1 ? ` on ${platformName(platform)}` : ""}`}>
      {measured.length > 0 ? <>
        <h3>Change over the range</h3>
        <div className="stats stats-tight">{measured.map((item) => <Stat key={item.metric} label={metricLabel(platform, item.metric)} value={formatSigned(item.netChange!)} note={<>{counted(item.postsWithChange, "post")}{item.postsDecreased > 0 && `, ${item.postsDecreased} went down`}<br />since {span(item.startObservedRange)}</>} />)}</div>
        {worst && <Notice tone="warn" title="This covers a longer time than the range">{worst.postsStartedLongBefore === worst.postsWithChange ? "The last count" : `For ${worst.postsStartedLongBefore} of ${worst.postsWithChange} posts the last count`} before the range is from long before it, the oldest from {formatDay(worst.startObservedRange.min!)}. Nothing was read in between, so part of the change is older than the range.</Notice>}
        <NotMeasured platform={platform} metrics={strict} />
        <p className="muted small">Posts already read before the range: the last exact count in it minus the last one before it.</p>
      </> : <p className="muted">Change over the range: not measurable, because {whyNot(strict, overview.window.from)}.{!since && " A second reading of the same post makes growth measurable."}</p>}
      <Since platform={platform} metrics={first} own={measured.length === 0} />
      <LeftOut platform={platform} note={since ? "What a post had before its first reading is not known, so it is not included." : undefined} metrics={strict.map((item) => ({ metric: item.metric, excluded: item.excluded, ...(item.postsUsingOlderReading > 0 ? { when: `${counted(item.postsUsingOlderReading, "post")} ${item.postsUsingOlderReading === 1 ? "uses" : "use"} an exact count from before a rounded or partial one` } : {}) }))} />
    </Card>;
  });
  return <div className={cards.length > 1 ? "grid-cards" : "stack"}>{cards}</div>;
}

/** The posts behind those figures: most gained first, new or old. */
export function TopPosts({ overview, base, names }: { overview: Overview; base: string; names: Map<string, string> }) {
  const top = overview.topGrowth;
  if (!top) return <p className="muted">No post has two comparable counts yet, so none can be ranked.</p>;
  const label = metricLabel(top.platform, top.metric).toLowerCase();
  const several = new Set(overview.selection.accounts.map((account) => account.platform)).size > 1;
  if (top.items.length === 0) return <p className="muted">No post gained {label}{several && ` on ${platformName(top.platform)}`} in this range. Other counts are in the chart above.</p>;
  return <><p className="muted small">By {label} gained in the range{several && ` on ${platformName(top.platform)}`}, new and older posts alike.</p>
    <ol className="ranked">{top.items.map((post) => <li key={post.postId}><div><a className="post-link" href={`${base}/posts/${post.postId}`}>{postName(post)}</a><span className="reason">{names.get(post.accountId) ?? "Account"}, {post.publishedAt ? `published ${formatDay(post.publishedAt)}` : "publish time missing"}</span></div>
      <div className="right"><strong className="num">{formatSigned(post.change)}</strong><span className="reason">to {formatCount(post.value)}, {post.basis === "sinceFirst" ? "since first reading" : "since"} {formatDay(post.startObservedAt)}{post.startedLongBefore && ", longer than the range"}</span></div></li>)}</ol></>;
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
