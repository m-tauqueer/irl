import { supportsMetric } from "@ca/contracts/post-metrics";
import { canManage, load, type ScopeDetail } from "../../../../lib/api";
import { loadAccounts } from "../../../../lib/accounts";
import { METRICS, SOURCE_LABEL, shownMetrics, postName, type Cohort, type Metric, type PostFact, type PostPage } from "../../../../lib/analytics";
import { metricLabel } from "../../../../lib/instagram";
import { formatAgo, formatRate, formatSigned, formatDay, reasonText } from "../../../../lib/format";
import { mapLimited } from "../../../../lib/limit";
import { PLATFORM_LABEL } from "../../../../lib/health";
import { apiQuery, pageQuery, selectionFrom } from "../../../../lib/range";
import { postQuery, postViewFrom, sortMetric, sortOptions } from "../../../../lib/sorting";
import { Filters } from "../../../filters";
import { Value, compareWords } from "../../../reading";
import { LinkedInMetricHelp } from "../../../linkedin-help";
import { Card, Empty, Notice, PageHead, Time } from "../../../ui";
import { Unavailable } from "../../../unavailable";

export const metadata = { title: "Posts" };
const PAGE = 20;
/** Count columns beside the post, rate and growth. More counts than this stay on the post's own page. */
const COLUMNS = 5;

/** Columns worth showing: the counts at least one post on the page has, and always the one the list is sorted by. */
function columnsFor(items: PostFact[], sorted: Metric | null): Metric[] {
  const has = new Set(items.flatMap((post) => shownMetrics(post.platform, [post])));
  const used = METRICS.filter((metric) => metric === sorted || (metric !== "core_engagements" && has.has(metric) && items.some((post) => post.metrics[metric].value !== null || post.metrics[metric].display !== null)));
  const kept = used.slice(0, COLUMNS);
  return sorted && !kept.includes(sorted) ? [...kept.slice(0, COLUMNS - 1), sorted] : kept;
}

export default async function PostsPage({ params, searchParams }: { params: Promise<{ scopeId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { scopeId } = await params;
  const query = await searchParams;
  const now = new Date();
  const selection = selectionFrom(query, now);
  const base = `/scopes/${encodeURIComponent(scopeId)}`;
  const cursor = typeof query.cursor === "string" ? query.cursor : null;
  const [scope, loaded] = await Promise.all([load<ScopeDetail>(base), loadAccounts(scopeId, now)]);
  if (!scope.ok) return <Unavailable code={scope.code} title="Posts" />;
  if (!loaded.ok) return <Unavailable code={loaded.code} title="Posts" />;
  const { accounts } = loaded.data;
  const platforms = [...new Set(accounts.map((account) => account.platform))].sort();
  const view = postViewFrom(query, platforms);
  const posts = await load<PostPage>(`${base}/analytics/posts?${apiQuery(selection, { limit: String(PAGE), cursor, ...postQuery(view) })}`);
  const names = new Map(accounts.map((account) => [account.accountId, account.label]));
  const comparisons = posts.ok ? await mapLimited(posts.data.items, 5, (post) => load<{ count: Cohort }>(`${base}/posts/${post.postId}/cohort?metric=likes&asOf=${selection.to}&knowledgeCutoffAt=${selection.cutoff}`)) : [];
  const items = posts.ok ? posts.data.items : [];
  const onlyPlatform = view.platform ?? (platforms.length === 1 ? platforms[0] : undefined);
  const sorted = sortMetric(view.sort);
  const columns = columnsFor(items, view.sort.startsWith("growth.") ? null : sorted);
  const growth: Metric = view.sort.startsWith("growth.") ? sorted! : "likes";
  const options = sortOptions(view.platform ? [view.platform] : platforms);
  const sortLabel = options.flatMap((group) => group.options).find((option) => option.value === view.sort)?.label ?? "publish time";
  const narrowed = view.search !== "" || view.platform !== null || selection.accountId !== null;
  const missing = (post: PostFact) => columns.filter((metric) => post.metrics[metric].value === null && post.metrics[metric].display === null);
  const files = `/api/v1${base}/export`;
  const only = selection.accountId ? `?accountId=${encodeURIComponent(selection.accountId)}` : "";
  const manages = canManage(scope.data.role);
  // Each account card holds its own "Add a post".
  const addTo = selection.accountId ?? (accounts.length === 1 ? accounts[0]!.accountId : null);
  const addPost = `${base}/accounts${addTo ? `#account-${addTo}` : ""}`;
  return <div className="stack">
    <PageHead title="Posts" actions={manages && accounts.length > 0 ? <div className="row"><a className="btn btn-primary" href={`${base}/update${selection.accountId ? `?accountId=${encodeURIComponent(selection.accountId)}` : ""}`}>Update counts</a><a className="btn" href={addPost}>Add post</a></div> : undefined}>Published in the range. Each count is the latest exact one read by its end.</PageHead>
    {accounts.length > 0 && <Filters key={JSON.stringify(view)} selection={selection} accounts={accounts}>
      {platforms.length > 1 && <label className="field">Platform<select className="input" name="platform" defaultValue={view.platform ?? ""}><option value="">All platforms</option>{platforms.map((name) => <option key={name} value={name}>{PLATFORM_LABEL[name] ?? name}</option>)}</select></label>}
      <label className="field">Sort by<select className="input" name="sort" defaultValue={view.sort}>{options.map((group) => <optgroup key={group.group} label={group.group}>{group.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</optgroup>)}</select></label>
      <label className="field">Order<select className="input" name="order" defaultValue={view.order}><option value="desc">{view.sort === "published" ? "Newest first" : "Highest first"}</option><option value="asc">{view.sort === "published" ? "Oldest first" : "Lowest first"}</option></select></label>
      <label className="field field-search">Search<input className="input" type="search" name="q" defaultValue={view.search} maxLength={200} placeholder="Name, text or link" autoComplete="off" /></label>
    </Filters>}
    {selection.problem && <Notice tone="warn">{selection.problem}</Notice>}
    {!posts.ok ? <Unavailable code={posts.code} title="Posts could not be listed" section />
      : items.length === 0 ? accounts.length === 0 ? <Empty title="No accounts yet" action={<a className="btn btn-primary" href={`${base}/accounts`}>{manages ? "Add an account" : "See accounts"}</a>}>Posts belong to an account.{manages ? " Add one first." : " An owner or admin can add the first one."}</Empty>
        : view.search ? <Empty title="No post matches" action={<a className="btn" href={`?${pageQuery(selection, { ...postQuery(view), q: null })}`}>Clear the search</a>}>{`Nothing published in this range has “${view.search}” in its name, text or link.`}</Empty>
          : <Empty title="No posts in this range" action={selection.range === "365" ? manages ? <a className="btn btn-primary" href={addPost}>Add a post</a> : undefined : <a className="btn" href={`?${pageQuery({ ...selection, range: "365" }, postQuery(view))}`}>Show 365 days</a>}>{selection.range === "365" ? "No post here was published in the last 365 days. For an older one, set the range to “Choose dates”." : narrowed ? "Try a longer range or other filters." : "Try a longer range."}</Empty>
        : <Card>
          <div className="table-wrap" tabIndex={0} role="region" aria-label="Posts"><table className="table table-stack table-dense" role="table"><caption className="sr-only">{`Posts by ${sortLabel.toLowerCase()}, ${view.order === "asc" ? "lowest or oldest" : "highest or newest"} first. Posts without that value come last.`}</caption>
            <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Post</th>{columns.map((metric) => <th key={metric} scope="col" role="columnheader" className="right">{metricLabel(onlyPlatform, metric)}</th>)}<th scope="col" role="columnheader" className="right">Engagement rate</th><th scope="col" role="columnheader" className="right">{metricLabel(onlyPlatform, growth)} gained</th><th scope="col" role="columnheader">Likes at the same age</th><th scope="col" role="columnheader">Read</th></tr></thead>
            <tbody role="rowgroup">{items.map((post, index) => {
              const compared = comparisons[index];
              const words = compared?.ok ? compareWords(compared.data.count) : { short: "Not loaded", why: "reload to try again" };
              const gained = post.growthSinceFirst[growth], rate = post.engagementRate, none = missing(post);
              return <tr key={post.postId} role="row">
                <td role="cell"><a className="post-link" href={`${base}/posts/${post.postId}`}>{postName(post)}</a><span className="reason">{names.get(post.accountId) ?? "Account"}, <Time at={post.publishedAt} /></span></td>
                {columns.map((metric) => <td key={metric} role="cell" className={`right${none.includes(metric) ? " no-value" : ""}`} data-label={metricLabel(post.platform, metric)}>{supportsMetric(post.platform, metric) ? <Value reading={post.metrics[metric]} older={post.olderReadings[metric]} /> : <span className="muted">Not on {PLATFORM_LABEL[post.platform] ?? post.platform}</span>}</td>)}
                <td role="cell" className={`right${rate.percent === null ? " no-value" : ""}`} data-label="Engagement rate">{rate.percent === null ? <span className="muted">No rate<span className="reason">{reasonText(rate.reason)}</span></span> : <span className="num">{formatRate(rate.percent)}%</span>}</td>
                <td role="cell" className={`right${gained.change === null ? " no-value" : ""}`} data-label={`${metricLabel(post.platform, growth)} gained`}>{gained.change === null ? <span className="muted">Not yet<span className="reason">{reasonText(gained.reason)}</span></span> : <span className="num">{formatSigned(gained.change)}<span className="reason">since {formatDay(gained.firstObservedAt!)}</span></span>}</td>
                <td role="cell" className={compared?.ok && compared.data.count.relativeMultiplier !== null ? "" : "no-value"} data-label="Likes at the same age">{words.short}<span className="reason">{words.why}</span></td>
                <td role="cell" className="read-at" data-label="Read">{post.latestObservation ? <>{formatAgo(post.latestObservation.observedAt, now)}<span className="reason">{SOURCE_LABEL[post.latestObservation.source.sourceKind]}</span></> : "Never"}</td>
              </tr>;
            })}</tbody></table></div>
          {items.some((post) => post.platform === "instagram") && <p className="muted small">For Instagram, Replies means comments. Views, reach and impressions are three different counts and are never compared.</p>}
          {items.some((post) => post.platform === "linkedin") && <LinkedInMetricHelp />}
          <details className="more"><summary>What these columns mean</summary><dl className="facts">
            <div><dt>Counts</dt><dd>The latest exact count. When the newest reading is rounded or left a count out, the exact one before it is shown with its date.</dd></div>
            <div><dt>Engagement rate</dt><dd>(Likes + replies + reposts) ÷ impressions, all from one reading.</dd></div>
            <div><dt>Gained</dt><dd>The latest exact count minus the first one stored here. What the post had before that is not known.</dd></div>
            <div><dt>Likes at the same age</dt><dd>Against the middle value of up to 30 earlier posts of the account when they were as old as this one. At least 10 are needed.</dd></div></dl></details>
          <div className="row">{cursor && <a className="btn" href={`?${pageQuery(selection, postQuery(view))}`}>Back to the start</a>}{posts.data.nextCursor && <a className="btn" href={`?${pageQuery(selection, { ...postQuery(view), cursor: posts.data.nextCursor }, true)}`}>{view.sort === "published" && view.order === "desc" ? "Older posts" : "More posts"}</a>}</div>
        </Card>}
    {posts.ok && !cursor && posts.data.undated.total > 0 && <Card title="Posts without a publication time"><p className="muted">These belong to no range and are left out of comparisons and totals by age.</p>
      <ul className="link-list">{posts.data.undated.items.map((post) => <li key={post.postId}><a href={`${base}/posts/${post.postId}`}><strong>{postName(post)}</strong><span className="muted small">{names.get(post.accountId) ?? "Account"}</span></a></li>)}</ul>
      {posts.data.undated.total > posts.data.undated.items.length && <p className="muted">Showing {posts.data.undated.items.length} of {posts.data.undated.total}.</p>}</Card>}
    {accounts.length > 0 && <Card title="Download as a spreadsheet"><p className="muted">{selection.accountId ? "All posts of this account" : "All posts in this workspace"}, whatever the filters above say. A count that was never read is an empty cell, not 0.</p>
      <div className="row"><a className="btn" href={`${files}/posts.csv${only}`} download>Posts (CSV)</a><a className="btn" href={`${files}/readings.csv${only}`} download>Every reading (CSV)</a></div></Card>}
  </div>;
}
