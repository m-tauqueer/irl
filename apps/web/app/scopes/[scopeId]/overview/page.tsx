import { canManage, load, type ScopeDetail } from "../../../../lib/api";
import { loadAccounts, type AccountView } from "../../../../lib/accounts";
import { METRICS, postName, type Basis, type Overview, type PostPage } from "../../../../lib/analytics";
import { formatCount, formatSigned, formatUtc, formatDay } from "../../../../lib/format";
import { metricLabel } from "../../../../lib/instagram";
import { loadFollowers } from "../../../../lib/followers";
import { apiQuery, lengthWords, pageQuery, selectionFrom } from "../../../../lib/range";
import { Filters } from "../../../filters";
import { FollowerChart, followerWords } from "../../../follower-chart";
import { Badge, Card, Empty, Notice, PageHead, Time } from "../../../ui";
import { Unavailable } from "../../../unavailable";
import { Growth, GrowthChart, platformName } from "./growth";
import { Totals, comparedWords } from "./totals";

export const metadata = { title: "Overview" };
type Query = Record<string, string | string[] | undefined>;

/** `chart=x:likes:window` from the address, or nothing when it is not a choice this page offers. */
function chartFrom(query: Query): Record<string, string> {
  const [platform, metric, basis] = typeof query.chart === "string" ? query.chart.split(":") : [];
  return platform && /^[a-z]{1,20}$/.test(platform) && METRICS.some((name) => name === metric) && (basis === "window" || basis === "sinceFirst") ? { chartPlatform: platform, chartMetric: metric!, chartBasis: basis } : {};
}

function Attention({ accounts, base }: { accounts: AccountView[]; base: string }) {
  if (accounts.length === 0) return null;
  return <Notice tone={accounts.some((account) => account.health.tone === "bad") ? "bad" : "warn"} title={accounts.length === 1 ? "1 account needs attention" : `${accounts.length} accounts need attention`}>
    <details className="more"><summary>Which and why</summary><ul>{accounts.map((account) => <li key={account.accountId}><strong>{account.label}</strong>: {account.health.label.toLowerCase()}. Newest post counts: <Time at={account.status?.lastPostObservationAt} fallback="none" />.</li>)}</ul>
      <p><a href={`${base}/accounts`}>See account health</a></p></details></Notice>;
}

function Followers({ overview, accounts, previous }: { overview: Overview; accounts: AccountView[]; previous: string }) {
  const names = new Map(accounts.map((account) => [account.accountId, account.label]));
  const counted = overview.audience.filter((item) => item.end !== null), none = overview.audience.filter((item) => item.end === null);
  return <>{counted.length === 0 ? <p className="muted">No follower counts in this range.</p> : <dl className="facts">{counted.map((item) => {
    const compared = overview.previousPeriod.followers.find((other) => other.accountId === item.accountId);
    return <div key={item.accountId}><dt>{names.get(item.accountId)}</dt><dd>{item.net === null ? <span className="muted">{followerWords(item)}</span> : <span className="num">{followerWords(item)}</span>}{item.net !== null && compared && <span className="reason">{comparedWords(compared, previous, "days")}{compared.status === "AVAILABLE" && ` in ${previous}`}</span>}</dd></div>;
  })}</dl>}
    {counted.length > 0 && none.length > 0 && <p className="muted small">No follower counts: {none.map((item) => names.get(item.accountId)).join(", ")}.</p>}</>;
}

export default async function OverviewPage({ params, searchParams }: { params: Promise<{ scopeId: string }>; searchParams: Promise<Query> }) {
  const { scopeId } = await params;
  const query = await searchParams;
  const now = new Date();
  const selection = selectionFrom(query, now, 7);
  const base = `/scopes/${encodeURIComponent(scopeId)}`;
  const chart = chartFrom(query);
  const [scope, loaded, overview] = await Promise.all([load<ScopeDetail>(base), loadAccounts(scopeId, now), load<Overview>(`${base}/overview?${apiQuery(selection, chart)}`)]);
  if (!scope.ok) return <Unavailable code={scope.code} title="Overview" />;
  if (!loaded.ok) return <Unavailable code={loaded.code} title="Overview" />;
  const { accounts } = loaded.data;
  const manages = canManage(scope.data.role);
  if (accounts.length === 0) return <div className="stack"><PageHead title="Overview" /><Empty title="No accounts yet" action={manages ? <a className="btn btn-primary" href={`${base}/accounts#add-account`}>Add an account</a> : undefined}>
    {manages ? "Add an account, then enter or import its first counts. Tracking starts then; earlier growth is not filled in." : "An owner or admin can add the first one. Tracking starts then."}</Empty></div>;
  const shown = accounts.filter((account) => !selection.accountId || account.accountId === selection.accountId);
  const single = shown.length === 1 ? shown[0]! : null;
  const series = overview.ok ? overview.data.growthSeries : null;
  const tracked = overview.ok ? overview.data.tracked : null;
  // The posts behind the chart: most gained first, on one platform, because counts of two platforms do not compare.
  const topMetric = series?.metric ?? "likes";
  const [top, followers] = await Promise.all([
    series ? load<PostPage>(`${base}/analytics/posts?${apiQuery(selection, { limit: "5", sort: `growth.${topMetric}`, platform: series.platform })}`) : null,
    single && tracked?.posts !== 0 ? loadFollowers(scopeId, { ...selection, accountId: single.accountId }) : null]);
  const names = new Map(accounts.map((account) => [account.accountId, account.label]));
  const previous = `the previous ${lengthWords(selection)}`;
  const best = top?.ok ? top.data.items.filter((post) => Number(post.growthSinceFirst[topMetric].change ?? 0) > 0) : [];
  const chartLink = (choice: { platform: string; metric: string; basis: Basis }) => `?${pageQuery(selection, { chart: `${choice.platform}:${choice.metric}:${choice.basis}` })}#growth`;
  const update = `${base}/update${single ? `?accountId=${encodeURIComponent(single.accountId)}` : ""}`;
  const head = <><PageHead title="Overview" actions={tracked?.postsWithReading ? <div className="row">{manages && <a className="btn btn-primary" href={update}>Update counts</a>}<a className="btn" href={`${base}/analyst?${pageQuery(selection)}#period`}>Ask AI Analyst</a></div> : undefined}>{formatUtc(`${selection.from.slice(0, 16)}Z`)} to {formatUtc(`${selection.to.slice(0, 16)}Z`)}</PageHead>
    {accounts.length > 1 || tracked?.postsWithReading ? <Filters selection={selection} accounts={accounts} extra={typeof query.chart === "string" && Object.keys(chart).length > 0 ? { chart: query.chart } : {}} /> : null}
    {selection.problem && <Notice tone="warn">{selection.problem}</Notice>}</>;
  const attention = <Attention accounts={shown.filter((account) => account.health.attention)} base={base} />;
  if (tracked && tracked.postsWithReading === 0) return <div className="stack">{head}
    {tracked.posts === 0 ? <Empty title="Add your first post" action={manages ? <a className="btn btn-primary" href={`${base}/accounts${single ? `#account-${single.accountId}` : ""}`}>Add a post</a> : undefined}>{manages ? `${single ? `${single.label} has` : "Your accounts have"} no posts here yet. Add one with its counts, and growth is measured from then on.` : "There are no posts here yet. An owner or admin can add the first one."}</Empty>
      : <Empty title="Enter the first counts" action={manages ? <a className="btn btn-primary" href={update}>Update counts</a> : undefined}>{`${tracked.posts === 1 ? "1 post is" : `${formatCount(tracked.posts)} posts are`} here, but no counts were read yet. The first counts are the starting point; the second ones show growth.`}</Empty>}
    {attention}</div>;
  return <div className="stack">
    {head}
    {!overview.ok ? <Notice tone="warn" title="Totals are unavailable">{overview.code === "NOT_FOUND" ? "The chosen account is not in this workspace. Choose another account." : overview.code === "VALIDATION_ERROR" ? "This selection holds too many posts to add up at once. Choose a shorter range or one account." : "Reload to try again. Stored data is not affected."}</Notice> : <>
      <Growth overview={overview.data} />
      {series && <GrowthChart overview={overview.data} series={series} link={chartLink} />}
    </>}
    {attention}
    <div className="grid-2">
      <Card title="Top posts" aside={<a href={`${base}/posts?${pageQuery(selection, series ? { sort: `growth.${topMetric}`, platform: series.platform } : {})}`}>All posts</a>}>
        {best.length === 0 ? <p className="muted">{top && !top.ok ? "Unavailable. Reload to try again." : "No post published in this range has gained anything between two readings yet."}</p> : <>
          <p className="muted small">Published in the range{new Set(accounts.map((account) => account.platform)).size > 1 && ` on ${platformName(series!.platform)}`}, by {metricLabel(series!.platform, topMetric).toLowerCase()} gained since first reading.</p>
          <ol className="ranked">{best.map((post) => { const grown = post.growthSinceFirst[topMetric]; return <li key={post.postId}><div><a className="post-link" href={`${base}/posts/${post.postId}`}>{postName(post)}</a><span className="reason">{names.get(post.accountId) ?? "Account"}, {formatDay(post.publishedAt)}</span></div>
            <div className="right"><strong className="num">{formatSigned(grown.change!)}</strong><span className="reason">to {formatCount(post.metrics[topMetric].value!)}, since {formatDay(grown.firstObservedAt!)}</span></div></li>; })}</ol></>}
      </Card>
      <Card title="Followers" aside={<a href={`${base}/audience${single ? `?${pageQuery({ ...selection, accountId: single.accountId })}` : ""}`}>Audience</a>}>
        {!overview.ok ? <p className="muted">Unavailable.</p> : <Followers overview={overview.data} accounts={accounts} previous={previous} />}
        {followers?.ok && followers.data.observations.items.length > 1 && <FollowerChart items={followers.data.observations.items} table="The Audience page lists the same values." />}
        {followers?.ok && followers.data.observations.nextCursor && <p className="muted small">The chart shows the first 500 readings. Audience has all of them.</p>}
        <p className="muted small">Net change between stored counts. It does not say which post brought a follower.</p>
      </Card>
    </div>
    {overview.ok && <Totals overview={overview.data} previous={previous} />}
    <details className="more card"><summary>Account status</summary><ul className="people">{shown.map((account) => <li key={account.accountId}><div><strong>{account.label}</strong><span className="muted small">{account.connectionStatus === "MANUAL_ONLY" ? <>Last entry: <Time at={account.lastManualEntryAt} /></> : <>Newest post counts: <Time at={account.status?.lastPostObservationAt} fallback="none" /></>}</span></div><Badge tone={account.health.tone}>{account.health.label}</Badge></li>)}</ul></details>
  </div>;
}
