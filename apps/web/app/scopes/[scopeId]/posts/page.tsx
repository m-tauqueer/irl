import { load, type ScopeDetail } from "../../../../lib/api";
import { loadAccounts } from "../../../../lib/accounts";
import { METRICS, SOURCE_LABEL, postName, type Cohort, type PostPage } from "../../../../lib/analytics";
import { metricLabel } from "../../../../lib/instagram";
import { METRIC_LABEL, formatAgo } from "../../../../lib/format";
import { mapLimited } from "../../../../lib/limit";
import { apiQuery, pageQuery, selectionFrom } from "../../../../lib/range";
import { Filters } from "../../../filters";
import { Value, compareWords } from "../../../reading";
import { LinkedInMetricHelp } from "../../../linkedin-help";
import { Card, Empty, Notice, PageHead, Time } from "../../../ui";
import { Unavailable } from "../../../unavailable";

export const metadata = { title: "Posts" };
const PAGE = 20;

export default async function PostsPage({ params, searchParams }: { params: Promise<{ scopeId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { scopeId } = await params;
  const query = await searchParams;
  const now = new Date();
  const selection = selectionFrom(query, now);
  const base = `/scopes/${encodeURIComponent(scopeId)}`;
  const cursor = typeof query.cursor === "string" ? query.cursor : null;
  const [scope, accounts, posts] = await Promise.all([load<ScopeDetail>(base), loadAccounts(scopeId, now), load<PostPage>(`${base}/analytics/posts?${apiQuery(selection, { limit: String(PAGE), cursor })}`)]);
  if (!scope.ok) return <Unavailable code={scope.code} title="Posts" />;
  if (!accounts.ok) return <Unavailable code={accounts.code} title="Posts" />;
  const names = new Map(accounts.data.accounts.map((account) => [account.accountId, account.label]));
  const comparisons = posts.ok ? await mapLimited(posts.data.items, 5, (post) => load<{ count: Cohort }>(`${base}/posts/${post.postId}/cohort?metric=likes&asOf=${selection.to}&knowledgeCutoffAt=${selection.cutoff}`)) : [];
  return <div className="stack">
    <PageHead title="Posts">Published in the range, newest first. Counts are each post&apos;s latest stored observation in that range.</PageHead>
    <Filters selection={selection} accounts={accounts.data.accounts} />
    {selection.problem && <Notice tone="warn">{selection.problem}</Notice>}
    {!posts.ok ? <Unavailable code={posts.code} title="Posts could not be listed" section /> : posts.data.items.length === 0 ? <Empty title="No posts in this range" action={accounts.data.accounts.length === 0 ? <a className="btn" href={`${base}/accounts`}>Accounts</a> : selection.range === "365" ? undefined : <a className="btn" href={`?${pageQuery({ ...selection, range: "365" })}`}>Show 365 days</a>}>
      {accounts.data.accounts.length === 0 ? "This scope has no accounts yet." : "Try a longer range or another account."}</Empty>
      : <Card>
        <table className="table table-stack" role="table"><caption className="sr-only">Posts with their latest stored counts</caption>
          <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Post</th>{METRICS.slice(0, 4).map((metric) => <th key={metric} scope="col" role="columnheader" className="right">{METRIC_LABEL[metric]}</th>)}<th scope="col" role="columnheader">Likes at the same age</th><th scope="col" role="columnheader">Observed</th></tr></thead>
          <tbody role="rowgroup">{posts.data.items.map((post, index) => {
            const compared = comparisons[index];
            const words = compared?.ok ? compareWords(compared.data.count) : { short: "Not loaded", why: "reload to try again" };
            return <tr key={post.postId} role="row">
              <td role="cell"><a className="post-link" href={`${base}/posts/${post.postId}`}>{postName(post)}</a><span className="reason">{names.get(post.accountId) ?? "Account"}, <Time at={post.publishedAt} /></span></td>
              {METRICS.slice(0, 4).map((metric) => <td key={metric} role="cell" className="right" data-label={metricLabel(post.platform, metric)}><Value reading={post.metrics[metric]} /></td>)}
              <td role="cell" data-label="Likes at the same age">{words.short}<span className="reason">{words.why}</span></td>
              <td role="cell" data-label="Observed">{post.latestObservation ? <>{formatAgo(post.latestObservation.observedAt, now)}<span className="reason">{SOURCE_LABEL[post.latestObservation.source.sourceKind]}</span></> : "Never"}</td>
            </tr>;
          })}</tbody></table>
        {posts.data.items.some((post) => post.platform === "instagram") && <p className="muted small">For Instagram, Replies means comments. Instagram views are not impressions.</p>}
        {posts.data.items.some((post) => post.platform === "linkedin") && <><p className="muted small">For LinkedIn, Replies means comments.</p><LinkedInMetricHelp /></>}
        <div className="row">{cursor && <a className="btn" href={`?${pageQuery(selection)}`}>Back to newest</a>}{posts.data.nextCursor && <a className="btn" href={`?${pageQuery(selection, { cursor: posts.data.nextCursor }, true)}`}>Older posts</a>}</div>
      </Card>}
    {posts.ok && !cursor && posts.data.undated.total > 0 && <Card title="Posts without a publication time"><p className="muted">These belong to no range and are left out of comparisons and totals by age.</p>
      <ul className="link-list">{posts.data.undated.items.map((post) => <li key={post.postId}><a href={`${base}/posts/${post.postId}`}><strong>{postName(post)}</strong><span className="muted small">{names.get(post.accountId) ?? "Account"}</span></a></li>)}</ul>
      {posts.data.undated.total > posts.data.undated.items.length && <p className="muted">Showing {posts.data.undated.items.length} of {posts.data.undated.total}.</p>}</Card>}
  </div>;
}
