import { canManage, load, type ScopeDetail } from "../../../../../lib/api";
import { METRICS, SOURCE_LABEL, postName, replacedText, type Cohort, type Metric, type PostAnalytics, type PostObservations } from "../../../../../lib/analytics";
import { ENTRY, INSTAGRAM_ENTRY, metricLabel } from "../../../../../lib/instagram";
import { InstagramNotes } from "../../../../instagram-notes";
import { formatCount, formatHours, formatRate, formatUtc, reasonCounts, reasonText } from "../../../../../lib/format";
import { handleOf, type AccountHealth } from "../../../../../lib/health";
import type { ChartPoint } from "../../../../../lib/series";
import { LinkedInMetricHelp } from "../../../../linkedin-help";
import { ActionForm } from "../../../../action-form";
import { ObservationKey } from "../../../../observation-key";
import { Value } from "../../../../reading";
import { TimeChart } from "../../../../time-chart";
import { Badge, Card, Empty, Notice, PageHead, Stat, Time } from "../../../../ui";
import { Unavailable } from "../../../../unavailable";
import { UtcInput } from "../../../../utc-input";

export const metadata = { title: "Post" };

function Comparison({ cohort, metric, base, rate }: { cohort: Cohort; metric: string; base: string; rate?: boolean }) {
  const show = (value: string | number) => rate ? `${formatRate(Number(value))}/h` : formatCount(value);
  const excluded = reasonCounts(cohort.excluded);
  const age = cohort.current?.ageHours;
  const basis = cohort.candidateCount === 0 ? <p className="muted small">This account has no earlier post of this kind.</p> : <p className="muted small">{cohort.examined} of {cohort.candidateCount} earlier posts from this account were checked{excluded ? `; not used: ${excluded}` : ""}.{cohort.toleranceSeconds !== null && ` A post counts when it was observed within ${formatHours(cohort.toleranceSeconds / 3600)} of the same age.`}</p>;
  if (cohort.status === "UNAVAILABLE" || !cohort.current) return <p>No comparison: {reasonText(cohort.reason)}.</p>;
  if (cohort.baseline === null || cohort.relativeMultiplier === null) return <><p><strong>{cohort.status === "BASELINE_ZERO" ? "The typical earlier post had 0 at this age, so there is no ratio." : `${cohort.cohortSize} earlier post${cohort.cohortSize === 1 ? "" : "s"} can be compared; 10 are needed.`}</strong> The measured value stands on its own: {show(cohort.current.value)}.</p>{basis}</>;
  const values = cohort.references.map((reference) => Number(reference.value));
  const top = Math.max(...values, Number(cohort.current.value)) || 1;
  const left = (value: string | number) => `${(Number(value) / top) * 100}%`;
  return <>
    <p><strong>{cohort.relativeMultiplier.toFixed(2)}× the typical earlier post</strong>{age != null && ` at ${formatHours(age)} old`}. This post: {show(cohort.current.value)}. Median of {cohort.cohortSize}: {show(cohort.baseline)}. It ranks above {Math.round(cohort.percentile ?? 0)}% of them (ties count half).</p>
    <div aria-hidden="true"><div className="strip"><span className="strip-axis" />{cohort.references.map((reference) => <i key={reference.postId} style={{ left: left(reference.value) }} />)}<b style={{ left: left(cohort.baseline) }} /><em style={{ left: left(cohort.current.value) }} /></div>
      <div className="strip-ends"><span>0</span><span>{show(top)}</span></div></div>
    <ul className="chart-key" aria-hidden="true"><li><svg width="14" height="14"><circle className="dot" cx="7" cy="7" r="6" /></svg>This post</li><li><svg width="14" height="14"><circle cx="7" cy="7" r="4.5" fill="var(--data-soft)" /></svg>Earlier posts</li><li><svg width="6" height="16"><line x1="3" x2="3" y1="0" y2="16" stroke="var(--ink)" strokeWidth="2" /></svg>Median</li></ul>
    {basis}
    <details className="more"><summary>The {cohort.cohortSize} posts compared by {metric}</summary><div className="table-wrap" tabIndex={0} role="region" aria-label="Posts in this comparison"><table className="table"><thead><tr><th scope="col">Post</th><th scope="col" className="right">Value</th><th scope="col" className="right">Age difference</th></tr></thead><tbody>
      {cohort.references.map((reference) => <tr key={reference.postId}><td><a href={`${base}/posts/${reference.postId}`}>{reference.postId.slice(0, 8)}</a></td><td className="right">{show(reference.value)}</td><td className="right">{formatHours(Math.abs(reference.ageDifferenceSeconds) / 3600)}</td></tr>)}</tbody></table></div></details>
    <p className="muted small">A rank among a small set of this account&apos;s own posts. It is not a score or a forecast.</p>
  </>;
}

const STATE: Record<string, { tone: "neutral" | "good" | "warn"; label: string }> = {
  NO_EXACT_OBSERVATION: { tone: "warn", label: "No exact value yet" }, SINGLE_OBSERVATION: { tone: "neutral", label: "One exact value" },
  BUILDING_BASELINE: { tone: "neutral", label: "Building a baseline" }, BASELINE_UNAVAILABLE: { tone: "neutral", label: "No baseline" }, READY: { tone: "good", label: "Comparable" },
};

export default async function PostPage({ params, searchParams }: { params: Promise<{ scopeId: string; postId: string }>; searchParams: Promise<{ metric?: string }> }) {
  const { scopeId, postId } = await params;
  const asked = (await searchParams).metric;
  const base = `/scopes/${encodeURIComponent(scopeId)}`;
  const now = new Date().toISOString();
  const at = `asOf=${now}&knowledgeCutoffAt=${now}`;
  const path = `${base}/posts/${encodeURIComponent(postId)}`;
  const [scope, observed, analytics, accounts] = await Promise.all([load<ScopeDetail>(base), load<PostObservations>(`${path}/observations?${at}`), load<PostAnalytics>(`${path}/analytics?${at}`), load<AccountHealth[]>(`${base}/accounts`)]);
  if (!scope.ok) return <Unavailable code={scope.code} title="Post" />;
  if (!observed.ok) return <Unavailable code={observed.code} title="Post" />;
  const { post, items } = observed.data;
  const account = accounts.ok ? accounts.data.find((item) => item.accountId === post.accountId) : undefined;
  const metric: Metric = METRICS.find((name) => name === asked) ?? "likes";
  const label = metricLabel(post.platform, metric);
  const facts = analytics.ok ? analytics.data.metrics[metric] : null;
  const engagement = analytics.ok ? analytics.data.engagement : null;
  const published = post.publishedAt ? Date.parse(post.publishedAt) : null;
  const points: ChartPoint[] = items.map((item) => {
    const reading = item.metrics[metric];
    const replaced = replacedText(reading, item.correction?.replaced[metric], formatCount);
    return {
      at: item.observedAt, value: reading.value, gapBefore: item.gapBefore, segment: item.segment, missing: reasonText(reading.reason), ...(reading.display ? { approximate: reading.display } : {}),
      ...(item.correction && replaced ? { corrected: `Corrected ${formatUtc(item.correction.correctedAt)}; it was ${replaced}` } : {}),
      note: [published ? `${formatHours((Date.parse(item.observedAt) - published) / 3_600_000)} after publishing` : null, SOURCE_LABEL[item.source.sourceKind]].filter(Boolean).join(", "),
    };
  });
  const latest = items.at(-1);
  return <div className="stack">
    <p><a href={`${base}/posts`}>All posts</a></p>
    <PageHead title={postName({ ...post, postId })} actions={<a className="btn" href={`${base}/analyst?postId=${encodeURIComponent(postId)}`}>Ask AI Analyst</a>}>
      {account ? handleOf(account) : "Account"}, {post.publishedAt ? <>published <Time at={post.publishedAt} /></> : "publication time missing"}</PageHead>
    <nav className="segments" aria-label="Metric">{METRICS.map((name) => <a key={name} href={`?metric=${name}`} aria-current={name === metric ? "true" : undefined}>{metricLabel(post.platform, name)}</a>)}</nav>
    {post.platform === "linkedin" && <LinkedInMetricHelp />}
    {items.length === 0 ? <Empty title="Nothing observed yet">A chart starts with the first stored observation. Until then no value is assumed, not even 0.</Empty> : <>
      {!facts ? <Notice tone="warn" title="Calculated values are unavailable">The stored observations below are complete. Reload to try again.</Notice> : <div className="stats">
        <Stat label={label} value={facts.value === null ? null : formatCount(facts.value)} missing="No exact value" note={facts.value === null ? facts.latestObservation?.display ? `Latest is about ${facts.latestObservation.display}` : reasonText(facts.reason) : <>Observed <Time at={facts.observedAt} /></>} />
        <Stat label="Change per hour" value={facts.velocity.perHour === null ? null : formatRate(facts.velocity.perHour)} missing="Not measurable" note={facts.velocity.perHour === null ? reasonText(facts.velocity.reason) : `Over the last ${formatHours(facts.velocity.intervalHours ?? 0)} interval${facts.velocity.status === "COUNTER_DECREASE" ? "; the count went down" : ""}`} />
        <Stat label="Change in that rate" value={facts.acceleration.perHourSquared === null ? null : `${formatRate(facts.acceleration.perHourSquared)} /h²`} missing="Not measurable" note={facts.acceleration.perHourSquared === null ? reasonText(facts.acceleration.reason ?? facts.acceleration.status) : "Between the last two intervals"} />
        <Stat label="Engagement rate" value={engagement?.percent == null ? null : `${formatRate(engagement.percent)}%`} missing="Unavailable" note={engagement?.percent == null ? reasonText(engagement?.reason) : `${formatCount(engagement.numerator!)} core engagements ÷ ${formatCount(engagement.denominatorValue!)} impressions`} />
      </div>}
      <Card title={`${label} over time`} aside={facts && <Badge tone={STATE[facts.dataState]?.tone ?? "neutral"}>{STATE[facts.dataState]?.label ?? facts.dataState}</Badge>}>
        <TimeChart points={points} name={label} zeroBase />
        {items.length === 1 && <p className="muted">One observation gives a count, not a rate. The second one will.</p>}
        <details className="more"><summary>All observations as a table</summary><div className="table-wrap" tabIndex={0} role="region" aria-label="Stored observations"><table className="table"><thead><tr><th scope="col">Observed</th>{METRICS.map((name) => <th key={name} scope="col" className="right">{metricLabel(post.platform, name)}</th>)}<th scope="col">Source</th></tr></thead>
          <tbody>{items.toReversed().map((item) => <tr key={item.snapshotId}><td><Time at={item.observedAt} /></td>{METRICS.map((name) => <td key={name} className="right"><Value reading={item.metrics[name]} />{replacedText(item.metrics[name], item.correction?.replaced[name], formatCount) && <span className="reason">was {replacedText(item.metrics[name], item.correction?.replaced[name], formatCount)}</span>}</td>)}<td>{SOURCE_LABEL[item.source.sourceKind]}{item.correction && <span className="reason">corrected <Time at={item.correction.correctedAt} /></span>}</td></tr>)}</tbody></table></div></details>
        {observed.data.omittedOlder > 0 && <p className="muted">Showing the newest {items.length} of {observed.data.total} observations.</p>}
      </Card>
      {facts && <div className="grid-2">
        <Card title={`${label} at the same age`}><Comparison cohort={facts.cohort} metric="count" base={base} /></Card>
        <Card title="Speed at the same age"><Comparison cohort={facts.velocityCohort} metric="speed" base={base} rate /></Card>
      </div>}
      {latest && post.platform !== "instagram" && <p className="muted small">Core engagements are likes + replies + reposts from one observation. Scores and projected reach are not calculated.</p>}
    </>}
    {post.platform === "instagram" && <InstagramNotes />}
    {canManage(scope.data.role) ? <Card title="Add an observation"><p className="muted">Enter what the post showed at a real time. Leave a count blank if you did not see it; blank is stored as missing, not 0. A value such as 1.2K stays approximate. Entries are marked self-reported.</p>
      <ActionForm endpoint={`/api/v1${path}/observations`} label="Add observation" done="Observation stored." messages={{ VALIDATION_ERROR: "Not stored. Use whole numbers or a form such as 1.2K, give at least one count, and a time after publishing that is not in the future.", CONFLICT: "An observation with other values already uses this entry. Reload and try again." }}>
        <div className="fields"><UtcInput name="observedAt" label="Observed at" required />{(post.platform === "instagram" ? INSTAGRAM_ENTRY : ENTRY).map((name) => <label key={name} className="field">{metricLabel(post.platform, name)}<input className="input" name={name} inputMode="text" autoComplete="off" maxLength={24} pattern="\s*(0|[1-9]\d{0,17}|\d{1,6}(\.\d{1,3})?[KMBkmb])\s*" title="A whole number, or a form such as 1.2K" /></label>)}</div>
        <ObservationKey />
      </ActionForm><p className="muted small">For CSV imports this post&apos;s <code>post_id</code> is <code>{postId}</code></p></Card> : <p className="muted">Owners and admins can add observations.</p>}
  </div>;
}
