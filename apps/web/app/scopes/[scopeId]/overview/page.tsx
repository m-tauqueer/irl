import { canManage, load, type ScopeDetail } from "../../../../lib/api";
import { loadAccounts } from "../../../../lib/accounts";
import { postName, type LifetimeMetric, type Overview, type PostPage, type WindowMetric } from "../../../../lib/analytics";
import { formatAgo, formatCount, formatRate, formatSigned, formatUtc, reasonCounts, reasonText } from "../../../../lib/format";
import { metricLabel } from "../../../../lib/instagram";
import { LinkedInMetricHelp } from "../../../linkedin-help";
import { PLATFORM_LABEL } from "../../../../lib/health";
import { loadFollowers } from "../../../../lib/followers";
import { apiQuery, pageQuery, selectionFrom } from "../../../../lib/range";
import { Filters } from "../../../filters";
import { FollowerChart, followerWords } from "../../../follower-chart";
import { Value } from "../../../reading";
import { Badge, Card, Empty, Notice, PageHead, Stat, Time } from "../../../ui";
import { Unavailable } from "../../../unavailable";

export const metadata = { title: "Overview" };
const posts = (count: number): string => `${count} post${count === 1 ? "" : "s"}`;

function WindowStats({ metrics, platform }: { platform: string; metrics: WindowMetric[] }) {
  return <div className="stats">{metrics.map((item) => <Stat key={item.metric} label={metricLabel(platform, item.metric)} value={item.netChange === null ? null : formatSigned(item.netChange)} missing="Not measurable"
    note={item.netChange === null ? reasonText(item.reason) : `${posts(item.postsWithChange)} measured${item.postsDecreased ? `, ${item.postsDecreased} went down` : ""}`} />)}</div>;
}
function LifetimeStats({ metrics, platform }: { platform: string; metrics: LifetimeMetric[] }) {
  return <div className="stats">{metrics.map((item) => <Stat key={item.metric} label={metricLabel(platform, item.metric)} value={item.total === null ? null : formatCount(item.total)} missing="Unavailable"
    note={item.total === null ? reasonText(item.reason) : `${posts(item.postsWithValue)}${item.postsMissing ? `, ${item.postsMissing} without a value` : ""}`} />)}</div>;
}

export default async function OverviewPage({ params, searchParams }: { params: Promise<{ scopeId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { scopeId } = await params;
  const now = new Date();
  const selection = selectionFrom(await searchParams, now, 7);
  const base = `/scopes/${encodeURIComponent(scopeId)}`;
  const [scope, loaded, overview, recent] = await Promise.all([load<ScopeDetail>(base), loadAccounts(scopeId, now), load<Overview>(`${base}/overview?${apiQuery(selection)}`), load<PostPage>(`${base}/analytics/posts?${apiQuery(selection, { limit: "5" })}`)]);
  if (!scope.ok) return <Unavailable code={scope.code} title="Overview" />;
  if (!loaded.ok) return <Unavailable code={loaded.code} title="Overview" />;
  const { accounts } = loaded.data;
  if (accounts.length === 0) return <div className="stack"><PageHead title="Overview" /><Empty title="No accounts in this scope" action={canManage(scope.data.role) ? <a className="btn btn-primary" href={`${base}/accounts#add-account`}>Add an account</a> : undefined}>
    {canManage(scope.data.role) ? "Add an account, then enter or import its first counts. Tracking starts then; earlier growth is not filled in." : "An owner or admin can add the first one. Tracking starts then."}</Empty></div>;
  const names = new Map(accounts.map((account) => [account.accountId, account.label]));
  const shown = accounts.filter((account) => !selection.accountId || account.accountId === selection.accountId);
  const attention = shown.filter((account) => account.health.attention);
  const single = shown.length === 1 ? shown[0]! : null;
  const followers = single ? await loadFollowers(scopeId, { ...selection, accountId: single.accountId }) : null;
  const platformTitle = (platform: string, count: number) => count > 1 ? ` on ${PLATFORM_LABEL[platform] ?? platform}` : "";
  return <div className="stack">
    <PageHead title="Overview" actions={<a className="btn" href={`${base}/analyst?${pageQuery(selection)}#period`}>Ask AI Analyst</a>}>{formatUtc(`${selection.from.slice(0, 16)}Z`)} to {formatUtc(`${selection.to.slice(0, 16)}Z`)}</PageHead>
    <Filters selection={selection} accounts={accounts} />
    {selection.problem && <Notice tone="warn">{selection.problem}</Notice>}
    {attention.length > 0 && <Notice tone={attention.some((account) => account.health.tone === "bad") ? "bad" : "warn"} title={attention.length === 1 ? "1 account needs attention" : `${attention.length} accounts need attention`}>
      <ul>{attention.map((account) => <li key={account.accountId}><strong>{account.label}</strong>: {account.health.label.toLowerCase()}. Newest post counts: <Time at={account.status?.lastPostObservationAt} fallback="none" />.</li>)}</ul>
      <p><a href={`${base}/accounts`}>See account health</a></p></Notice>}
    {!overview.ok ? <Notice tone="warn" title="Totals are unavailable">{overview.code === "NOT_FOUND" ? "The chosen account is not in this scope. Choose another account." : overview.code === "VALIDATION_ERROR" ? "This selection holds too many posts to add up at once. Choose a shorter range or one account." : "Reload to try again. Stored data is not affected."}</Notice> : <>
      {overview.data.windowChange.map((group) => <Card key={group.platform} title={`Change during the range${platformTitle(group.platform, overview.data.windowChange.length)}`} aside={<span className="muted small">{posts(group.posts)} observed</span>}>
        <WindowStats metrics={group.metrics} platform={group.platform} />
        <p className="muted small">Each post&apos;s last value in the range minus its value at the start. A post with no observation before the start is left out, not counted from 0.</p>
        {group.metrics.some((item) => reasonCounts(item.excluded)) && <details className="more"><summary>Posts left out and why</summary><dl className="facts">{group.metrics.filter((item) => reasonCounts(item.excluded)).map((item) => <div key={item.metric}><dt>{metricLabel(group.platform, item.metric)}</dt><dd>{reasonCounts(item.excluded)}</dd></div>)}</dl></details>}
      </Card>)}
      {overview.data.lifetime.map((group) => { const rate = group.weightedEngagementRate; return <Card key={group.platform} title={`Posts published in the range${platformTitle(group.platform, overview.data.lifetime.length)}`} aside={<span className="muted small">{posts(group.posts)}</span>}>
        <LifetimeStats metrics={group.metrics} platform={group.platform} />
        {group.platform === "linkedin" && <LinkedInMetricHelp />}
        <p>Engagement rate: {rate.percent === null ? <span className="muted">unavailable, {reasonText(rate.reason)}</span> : <><strong className="num">{formatRate(rate.percent)}%</strong> <span className="muted">({formatCount(rate.numerator!)} core engagements ÷ {formatCount(rate.denominatorValue!)} impressions, {posts(rate.postsIncluded)}{rate.postsExcluded ? `, ${rate.postsExcluded} left out` : ""})</span></>}</p>
        <p className="muted small">Lifetime totals as stored at the end of the range, each post once. They are not activity received during the range.</p>
        {(rate.postsExcluded > 0 || group.metrics.some((item) => item.postsMissing > 0)) && <details className="more"><summary>Missing values and why</summary><dl className="facts">{group.metrics.filter((item) => item.postsMissing > 0).map((item) => <div key={item.metric}><dt>{metricLabel(group.platform, item.metric)}</dt><dd>{reasonCounts(item.missingReasons)}</dd></div>)}{rate.postsExcluded > 0 && <div><dt>Engagement rate</dt><dd>{reasonCounts(rate.excluded)}</dd></div>}</dl></details>}
      </Card>; })}
    </>}
    <div className="grid-2">
      <Card title="Followers" aside={<a href={`${base}/audience${single ? `?${pageQuery({ ...selection, accountId: single.accountId })}` : ""}`}>Audience</a>}>
        {single && followers?.ok ? <><p><strong>{followerWords(followers.data)}</strong></p>{followers.data.observations.items.length > 0 && <FollowerChart items={followers.data.observations.items} table="The Audience page lists the same values." />}{followers.data.observations.nextCursor && <p className="muted small">The chart shows the first 500 observations. Audience has all of them.</p>}</>
          : !overview.ok ? <p className="muted">Unavailable.</p> : <dl className="facts">{overview.data.audience.map((item) => <div key={item.accountId}><dt>{names.get(item.accountId)}</dt><dd>{item.net === null ? <span className="muted">{followerWords(item)}</span> : <span className="num">{followerWords(item)}</span>}</dd></div>)}</dl>}
        <p className="muted small">Net change between stored counts. It does not say which post brought a follower.</p>
      </Card>
      <Card title="Collection health"><ul className="people">{shown.map((account) => <li key={account.accountId}><div><strong>{account.label}</strong><span className="muted small">{account.connectionStatus === "MANUAL_ONLY" ? <>Last entry: <Time at={account.lastManualEntryAt} /></> : <>Newest post counts: <Time at={account.status?.lastPostObservationAt} fallback="none" /></>}</span></div><Badge tone={account.health.tone}>{account.health.label}</Badge></li>)}</ul></Card>
    </div>
    <Card title="Recent posts" aside={<a href={`${base}/posts?${pageQuery(selection)}`}>All posts</a>}>
      {!recent.ok ? <p className="muted">Unavailable. Reload to try again.</p> : recent.data.items.length === 0 ? <p className="muted">No posts were published in this range.</p> : <table className="table table-stack" role="table"><caption className="sr-only">Newest posts in the range</caption>
        <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Post</th><th scope="col" role="columnheader" className="right">Impressions</th><th scope="col" role="columnheader" className="right">Likes</th><th scope="col" role="columnheader">Observed</th></tr></thead>
        <tbody role="rowgroup">{recent.data.items.map((post) => <tr key={post.postId} role="row"><td role="cell"><a className="post-link" href={`${base}/posts/${post.postId}`}>{postName(post)}</a><span className="reason">{names.get(post.accountId) ?? "Account"}, <Time at={post.publishedAt} /></span></td>
          <td role="cell" className="right" data-label={metricLabel(post.platform, "impressions")}><Value reading={post.metrics.impressions} /></td><td role="cell" className="right" data-label="Likes"><Value reading={post.metrics.likes} /></td><td role="cell" data-label="Observed" className="wide">{post.latestObservation ? formatAgo(post.latestObservation.observedAt, now) : "Never"}</td></tr>)}</tbody></table>}
      {recent.ok && recent.data.items.some((post) => post.platform === "instagram") && <p className="muted small">Instagram views are not impressions.</p>}
    </Card>
  </div>;
}
