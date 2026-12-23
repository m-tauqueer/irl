import { canManage, load, type ScopeDetail } from "../../../../../lib/api";
import { countersFor } from "@ca/contracts/post-metrics";
import { SOURCE_LABEL, postName, replacedText, shownMetrics, type Cohort, type Metric, type PostAnalytics, type PostObservations } from "../../../../../lib/analytics";
import { metricLabel } from "../../../../../lib/instagram";
import { InstagramNotes } from "../../../../instagram-notes";
import { formatCount, formatHours, formatRate, formatUtc, reasonCounts, reasonText } from "../../../../../lib/format";
import { handleOf, type AccountHealth } from "../../../../../lib/health";
import type { ChartPoint } from "../../../../../lib/series";
import { LinkedInMetricHelp } from "../../../../linkedin-help";
import { ActionForm } from "../../../../action-form";
import { CountFields } from "../../../../count-fields";
import { AddReadingForm, RevisionForms } from "../../../../entry-forms";
import { LocalTime } from "../../../../local-time";
import { Value } from "../../../../reading";
import { TimeChart } from "../../../../time-chart";
import { Badge, Card, Empty, Notice, PageHead, Stat, Time } from "../../../../ui";
import { Unavailable } from "../../../../unavailable";

export const metadata = { title: "Post" };
interface PostEntry { name: string | null; url: string | null; text: string | null; publishedAt: string | null; byHand: boolean }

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

export default async function PostPage({ params, searchParams }: { params: Promise<{ scopeId: string; postId: string }>; searchParams: Promise<{ metric?: string; correct?: string }> }) {
  const { scopeId, postId } = await params;
  const { metric: asked, correct } = await searchParams;
  const base = `/scopes/${encodeURIComponent(scopeId)}`;
  const now = new Date().toISOString();
  const at = `asOf=${now}&knowledgeCutoffAt=${now}`;
  const path = `${base}/posts/${encodeURIComponent(postId)}`;
  const [scope, observed, analytics, accounts, entered] = await Promise.all([load<ScopeDetail>(base), load<PostObservations>(`${path}/observations?${at}`), load<PostAnalytics>(`${path}/analytics?${at}`), load<AccountHealth[]>(`${base}/accounts`), load<PostEntry>(`${path}/entry`)]);
  if (!scope.ok) return <Unavailable code={scope.code} title="Post" />;
  if (!observed.ok) return <Unavailable code={observed.code} title="Post" />;
  const { post, items } = observed.data;
  const account = accounts.ok ? accounts.data.find((item) => item.accountId === post.accountId) : undefined;
  const metrics = shownMetrics(post.platform, items);
  const metric: Metric = metrics.find((name) => name === asked) ?? "likes";
  const manages = canManage(scope.data.role);
  const entry = entered.ok ? entered.data : null;
  const here = `${path}?metric=${metric}`;
  const correcting = correct ? items.find((item) => item.snapshotId === correct && item.source.trust === "SELF_REPORTED") : undefined;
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
  // The reading behind the count shown, when a person entered it.
  const newest = items.findLast((item) => item.metrics[metric].value !== null) ?? items.findLast((item) => item.metrics[metric].display !== null);
  const fix = manages && newest?.source.trust === "SELF_REPORTED" ? <> <a href={`${here}&correct=${newest.snapshotId}`}>Fix this number</a></> : null;
  const adding = manages ? <Card title="Add a reading" id="add-reading"><p className="muted">Enter what the post showed. Leave a count blank if you did not see it: blank is missing, not 0. A value such as 1.2K stays approximate. Readings by hand are marked self-reported.</p>
    <AddReadingForm endpoint={`/api/v1${path}`} platform={post.platform} correctHref={`${here}&correct=`} />
    <p className="muted small">For CSV imports this post&apos;s <code>post_id</code> is <code>{postId}</code></p></Card> : <p className="muted">Owners and admins can add readings.</p>;
  return <div className="stack">
    <p><a href={`${base}/posts`}>All posts</a></p>
    <PageHead title={postName({ ...post, postId })} actions={<div className="row">{manages && items.length > 0 && <a className="btn btn-primary" href="#add-reading">Add reading</a>}<a className="btn" href={`${base}/analyst?postId=${encodeURIComponent(postId)}`}>Ask AI Analyst</a></div>}>
      {account ? handleOf(account) : "Account"}, {post.publishedAt ? <>published <Time at={post.publishedAt} /></> : "publish time missing"}{entry?.url && <>, <a href={entry.url} target="_blank" rel="noreferrer nofollow">open the post<span className="sr-only"> (new tab)</span></a></>}</PageHead>
    {manages && !post.publishedAt && entry?.byHand && <Notice tone="warn" title="No publish time">Without it this post is left out of ranges and comparisons. <a href="#details">Add the time</a></Notice>}
    {manages && correct && (correcting ? <Card title="Correct a reading" id="correct"><p className="muted">Read <Time at={correcting.observedAt} />. Change what is wrong; a count left blank becomes missing. The first values stay on record.</p>
      <RevisionForms endpoint={`/api/v1${path}/observations/${correcting.snapshotId}`} back={here} platform={post.platform}><CountFields platform={post.platform} values={Object.fromEntries(countersFor(post.platform).map((name) => [name, correcting.metrics[name].value ?? correcting.metrics[name].display ?? ""]))} /></RevisionForms></Card>
      : <Notice tone="warn" title="That reading cannot be corrected">It was corrected or withdrawn already, or it was not entered by hand.</Notice>)}
    <nav className="segments" aria-label="Metric">{metrics.map((name) => <a key={name} href={`?metric=${name}`} aria-current={name === metric ? "true" : undefined}>{metricLabel(post.platform, name)}</a>)}</nav>
    {post.platform === "linkedin" && <LinkedInMetricHelp />}
    {items.length === 0 ? <Empty title="No readings yet">A chart starts with the first reading. Until then no value is assumed, not even 0.</Empty> : <>
      {!facts ? <Notice tone="warn" title="Calculated values are unavailable">The stored readings below are complete. Reload to try again.</Notice> : <div className="stats">
        <Stat label={label} value={facts.value === null ? null : formatCount(facts.value)} missing="No exact value" note={<>{facts.value === null ? facts.latestObservation?.display ? `Latest is about ${facts.latestObservation.display}` : reasonText(facts.reason) : <>Read <Time at={facts.observedAt} /></>}{fix}</>} />
        <Stat label="Change per hour" value={facts.velocity.perHour === null ? null : formatRate(facts.velocity.perHour)} missing="Not measurable" note={facts.velocity.perHour === null ? reasonText(facts.velocity.reason) : `Over the last ${formatHours(facts.velocity.intervalHours ?? 0)} interval${facts.velocity.status === "COUNTER_DECREASE" ? "; the count went down" : ""}`} />
        <Stat label="Change in that rate" value={facts.acceleration.perHourSquared === null ? null : `${formatRate(facts.acceleration.perHourSquared)}/h each hour`} missing="Not measurable" note={facts.acceleration.perHourSquared === null ? reasonText(facts.acceleration.reason ?? facts.acceleration.status) : "Between the last two intervals"} />
        <Stat label="Engagement rate" value={engagement?.percent == null ? null : `${formatRate(engagement.percent)}%`} missing="Unavailable" note={engagement?.percent == null ? reasonText(engagement?.reason) : <>{formatCount(engagement.numerator!)} engagements ÷ {formatCount(engagement.denominatorValue!)} impressions{engagement.usesOlderReading && <>, read <Time at={engagement.observedAt} /></>}</>} />
      </div>}
      <Card title={`${label} over time`} aside={facts && <Badge tone={STATE[facts.dataState]?.tone ?? "neutral"}>{STATE[facts.dataState]?.label ?? facts.dataState}</Badge>}>
        <TimeChart points={points} name={label} zeroBase />
        {items.length === 1 && <p className="muted">One reading gives a count, not a rate. The second one will.</p>}
        <details className="more"><summary>All readings as a table</summary><div className="table-wrap" tabIndex={0} role="region" aria-label="Stored readings"><table className="table"><thead><tr><th scope="col">Read</th>{metrics.map((name) => <th key={name} scope="col" className="right">{metricLabel(post.platform, name)}</th>)}<th scope="col">Source</th>{manages && <th scope="col">Change</th>}</tr></thead>
          <tbody>{items.toReversed().map((item) => <tr key={item.snapshotId}><td><Time at={item.observedAt} /></td>{metrics.map((name) => <td key={name} className="right"><Value reading={item.metrics[name]} />{replacedText(item.metrics[name], item.correction?.replaced[name], formatCount) && <span className="reason">was {replacedText(item.metrics[name], item.correction?.replaced[name], formatCount)}</span>}</td>)}<td>{SOURCE_LABEL[item.source.sourceKind]}{item.correction && <span className="reason">corrected <Time at={item.correction.correctedAt} /></span>}</td>{manages && <td>{item.source.trust === "SELF_REPORTED" ? <a href={`${here}&correct=${item.snapshotId}`}>Correct<span className="sr-only"> the reading of {formatUtc(item.observedAt)}</span></a> : <span className="muted">Collected</span>}</td>}</tr>)}</tbody></table></div></details>
        {observed.data.omittedOlder > 0 && <p className="muted">Showing the newest {items.length} of {observed.data.total} readings.</p>}
      </Card>
      {adding}
      {facts && <div className="grid-2">
        <Card title={`${label} at the same age`}><Comparison cohort={facts.cohort} metric="count" base={base} /></Card>
        <Card title="Speed at the same age"><Comparison cohort={facts.velocityCohort} metric="speed" base={base} rate /></Card>
      </div>}
      {latest && post.platform !== "instagram" && <p className="muted small">Engagements are likes + replies + reposts from one reading. Scores and projected reach are not calculated.</p>}
    </>}
    {post.platform === "instagram" && <InstagramNotes />}
    {items.length === 0 && adding}
    {manages && entry?.byHand && <Card title="Post details" id="details"><details className="more" open={!post.publishedAt}><summary>Edit name, link, text or publish time</summary>
      <ActionForm endpoint={`/api/v1${path}/edit`} label="Save changes" done="Saved." variant="default"><div className="fields">
        <label className="field">Name<input className="input" name="name" required maxLength={120} autoComplete="off" defaultValue={entry.name ?? ""} /></label>
        <LocalTime name="publishedAt" label="Published at" required={entry.publishedAt !== null} initial={entry.publishedAt} hint="Leave blank if unknown" /></div>
        <label className="field">Link<input className="input" name="url" maxLength={500} inputMode="url" autoComplete="off" defaultValue={entry.url ?? ""} /></label>
        <label className="field">Text<textarea className="input entry-text" name="text" rows={3} maxLength={4000} defaultValue={entry.text ?? ""} /></label></ActionForm></details>
      <details className="more"><summary>Remove this post</summary><p>It disappears from lists, totals and comparisons, and reports about it are withheld. You can use its name again. The record stays in exports, marked as removed, until the whole scope is erased.</p>
        <ActionForm endpoint={`/api/v1${path}/remove`} label="Remove post" variant="danger" redirectTo={`${base}/posts`} confirm="There is no button to bring it back." /></details></Card>}
  </div>;
}
