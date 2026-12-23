import type { Compared, Overview } from "../../../../lib/analytics";
import { counted, formatCount, formatRate, formatSigned, formatDay, reasonCounts, reasonText } from "../../../../lib/format";
import { metricLabel } from "../../../../lib/instagram";
import { LinkedInMetricHelp } from "../../../linkedin-help";
import { Card, Stat } from "../../../ui";
import { platformName } from "./growth";

const share = (value: number): string => `${Math.floor(value * 100)}%`;
/** The earlier period in words. Without enough coverage it gives the reason and no percentage. */
export function comparedWords(item: Compared, previous: string, unit: "posts" | "days"): string {
  if (item.status === "AVAILABLE") return `${item.changePercent! > 0 ? "+" : ""}${formatRate(item.changePercent!)}%, was ${formatCount(item.previous.value!)}`;
  const signed = (value: string | null) => (unit === "days" ? formatSigned : formatCount)(value ?? "0");
  const why: Record<string, string> = {
    NO_CURRENT_VALUE: "nothing to compare", NO_PREVIOUS_VALUE: "it has no counts", PREVIOUS_NOT_ABOVE_ZERO: `which was ${signed(item.previous.value)}`, CURRENT_NOT_ABOVE_ZERO: `which was ${signed(item.previous.value)}`, PREVIOUS_NOT_TRACKED: "collection started later",
    CURRENT_COVERAGE_TOO_LOW: unit === "posts" ? `only ${share(item.current.coverage)} of these posts have a count` : `readings cover ${share(item.current.coverage)} of this range`,
    PREVIOUS_COVERAGE_TOO_LOW: unit === "posts" ? `only ${share(item.previous.coverage)} of its posts had a count` : `readings cover ${share(item.previous.coverage)} of it`,
  };
  return `${unit === "days" ? "No comparison with" : "Compared with"} ${previous}${unit === "days" ? "" : ": not available"}, ${why[item.status] ?? "it could not be read"}`;
}

/** Lifetime counts of the posts published in the range, with the period before beside them. */
export function Totals({ overview, previous }: { overview: Overview; previous: string }) {
  const shown = overview.lifetime.filter((group) => group.posts > 0).sort((left, right) => right.posts - left.posts);
  if (shown.length === 0) return <Card title="Posts published in the range"><p className="muted">No posts were published in this range.</p></Card>;
  const cards = shown.map((group) => {
    const rate = group.weightedEngagementRate;
    const before = overview.previousPeriod.totals.find((item) => item.platform === group.platform);
    const measured = group.metrics.filter((item) => item.total !== null);
    const compared = measured.map((item) => before?.metrics.find((other) => other.metric === item.metric));
    // One shared reason is said once, not under every figure.
    const reasons = new Set(compared.map((item) => item ? comparedWords(item, previous, "posts") : null));
    const shared = compared.every((item) => item && item.status !== "AVAILABLE") && reasons.size === 1 ? [...reasons][0] : null;
    return <Card key={group.platform} title={`Posts published in the range${shown.length > 1 ? ` on ${platformName(group.platform)}` : ""}`} aside={<span className="muted small">{counted(group.posts, "post")}{before && `, ${formatCount(before.posts.previous)} in ${previous}`}</span>}>
      {measured.length === 0 ? <p className="muted">None of these posts has an exact count yet.</p> : <div className="stats stats-tight">{measured.map((item, index) => <Stat key={item.metric} label={metricLabel(group.platform, item.metric)} value={formatCount(item.total!)}
        note={<>{counted(item.postsWithValue, "post")}{item.postsMissing > 0 && `, ${item.postsMissing} without a count`}{!shared && compared[index] && <><br />{comparedWords(compared[index]!, previous, "posts")}</>}</>} />)}</div>}
      {shared ? <p className="muted small">{shared}.</p> : compared.some((item) => item?.status === "AVAILABLE") && <p className="muted small">Percentages compare with posts published in {previous}, as they were read at its end.</p>}
      {rate.percent !== null && <p>Engagement rate: <strong className="num">{formatRate(rate.percent)}%</strong> <span className="muted">({formatCount(rate.numerator!)} engagements ÷ {formatCount(rate.denominatorValue!)} impressions, {counted(rate.postsIncluded, "post")}{rate.postsExcluded ? `, ${rate.postsExcluded} left out` : ""})</span></p>}
      <p className="muted small">Everything these posts have collected so far, as read by the end of the range. It is not what arrived during the range.</p>
      {group.platform === "linkedin" && <LinkedInMetricHelp />}
      <details className="more"><summary>How these numbers are made</summary>
        <p className="muted small">Engagements are likes + replies + reposts from one reading. A rounded or partial reading does not replace an exact one: the latest exact count is used.</p>
        <dl className="facts">{group.metrics.map((item) => <div key={item.metric}><dt>{metricLabel(group.platform, item.metric)}</dt><dd>{item.observedRange.min && <>Read {formatDay(item.observedRange.min)} to {formatDay(item.observedRange.max!)}</>}{item.postsUsingOlderReading > 0 && `; ${counted(item.postsUsingOlderReading, "post")} ${item.postsUsingOlderReading === 1 ? "uses" : "use"} an older reading`}{item.postsMissing > 0 && <>{item.observedRange.min && <br />}Without a count: {reasonCounts(item.missingReasons)}</>}</dd></div>)}
          {rate.postsExcluded > 0 && <div><dt>Engagement rate</dt><dd>{rate.percent === null && `Not available: ${reasonText(rate.reason)}. `}Left out: {reasonCounts(rate.excluded)}</dd></div>}</dl></details>
    </Card>;
  });
  return <div className={cards.length > 1 ? "grid-cards" : "stack"}>{cards}</div>;
}
