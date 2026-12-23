import { loadAccounts } from "../../../../lib/accounts";
import { postName, type PostPage } from "../../../../lib/analytics";
import { load, type ScopeDetail } from "../../../../lib/api";
import { formatAgo } from "../../../../lib/format";
import { pageQuery, selectionFrom } from "../../../../lib/range";
import { WRITER_LABEL, allowance, failureOf, offText, subjectRange, subjectTitle, type ReportOverview, type ReportRequestRow } from "../../../../lib/reports";
import { ActionForm } from "../../../action-form";
import { ObservationKey } from "../../../observation-key";
import { Badge, Card, Empty, Notice, PageHead, Time } from "../../../ui";
import { Unavailable } from "../../../unavailable";
import { DeletedNotice } from "./deleted";
import { ReportProgress } from "./progress";

export const metadata = { title: "AI Analyst" };
const DONE = { QUEUED: "Report requested. It appears below when it is ready.", COALESCED: "This report is already being written. No extra request was counted.", CACHED: "This report is already stored below. Nothing new was requested.", REPLAYED: "This request was already accepted." };
const REFUSED = {
  AI_POLICY_BLOCKED: "Not requested. This account holds data collected from the platform, which may not be sent to a model. Accounts with only hand-entered or imported counts can have reports.",
  AI_NO_EVIDENCE: "Not requested. There is no exact count to explain here yet.",
  AI_BUSY: "Not requested. As many reports as allowed are being written now. Try again when one is done.",
  BUDGET_EXHAUSTED: "Not requested. The AI usage limit does not leave room for another report.",
  CAPABILITY_UNAVAILABLE: "Not requested. AI reports are off on this installation.",
  VALIDATION_ERROR: "Not requested. Choose a period of 1 to 366 days, or a shorter one if the account has very many posts.",
};
type Query = Record<string, string | string[] | undefined>;

function Request({ row, base, open }: { row: ReportRequestRow; base: string; open: boolean }) {
  const failed = row.state === "FAILED" ? failureOf(row.failure) : null;
  const { subject } = row;
  return <li><div><strong>{subjectTitle(subject)}</strong><span className="muted small">{subjectRange(subject)}{subjectRange(subject) && ". "}Asked for <Time at={row.requestedAt} />{row.mine ? " by you" : " by someone in this scope"}.</span>{failed && <span>{failed.text}</span>}</div>
    <div className="row"><Badge tone={failed ? "warn" : "neutral"} {...(failed ? {} : { icon: "clock" as const })}>{failed ? "Failed" : row.state === "RUNNING" ? "Being written" : "Queued"}</Badge>
      {failed?.retry && open && !subject.removed && <ActionForm endpoint={`${base}/reports`} label="Try again" subject={subjectTitle(subject)} variant="default" done={DONE} messages={REFUSED}>
        {subject.type === "post" ? <input type="hidden" name="postId" value={subject.postId} /> : <><input type="hidden" name="accountId" value={subject.accountId} /><input type="hidden" name="from" value={subject.from} /><input type="hidden" name="to" value={subject.to} /></>}
        <ObservationKey name="requestIdentity" /></ActionForm>}</div></li>;
}

export default async function AnalystPage({ params, searchParams }: { params: Promise<{ scopeId: string }>; searchParams: Promise<Query> }) {
  const { scopeId } = await params;
  const query = await searchParams;
  const id = encodeURIComponent(scopeId);
  const now = new Date();
  const [scope, loaded, accounts, posts] = await Promise.all([load<ScopeDetail>(`/scopes/${id}`), load<ReportOverview>(`/scopes/${id}/reports`), loadAccounts(scopeId, now), load<PostPage>(`/scopes/${id}/analytics/posts?limit=100&from=${new Date(now.getTime() - 365 * 86_400_000).toISOString()}`)]);
  if (!scope.ok) return <Unavailable code={scope.code} title="AI Analyst" />;
  if (!loaded.ok) return <Unavailable code={loaded.code} title="AI Analyst" />;
  const { availability, writer, requests, reports } = loaded.data;
  const open = availability.status !== "OFF";
  const names = accounts.ok ? accounts.data.accounts : [];
  const choices = posts.ok ? [...posts.data.items, ...posts.data.undated.items] : [];
  const postId = typeof query.postId === "string" ? query.postId : undefined;
  const selection = selectionFrom(query, now, 30);
  const active = requests.filter((row) => row.state !== "FAILED").length;
  const base = `/api/v1/scopes/${id}`;
  const label = (accountId: string) => names.find((account) => account.accountId === accountId)?.label;
  const personal = scope.data.kind === "PERSONAL";
  const off = availability.status === "OFF" ? offText(availability.reason) : null;
  const room = allowance(availability, active);
  return <div className="stack">
    <PageHead title="AI Analyst">{writer ? <>{WRITER_LABEL[writer.provider] ?? writer.provider} explains stored counts in words. </> : "A model explains stored counts in words. "}Every number is calculated here, without a model.</PageHead>
    {query.deleted === "1" && <DeletedNotice />}
    <ReportProgress active={active} summary={`${active} report${active === 1 ? "" : "s"} in progress, ${requests.length - active} failed, ${reports.length} stored.`} />
    {off && <Notice title={off.title}>{off.text} All other pages work without it.{(availability.status === "OFF" && (availability.reason === "AI_DISABLED" || availability.reason === "LIVE_DISPATCH_OFF")) && " Nothing is sent to a model."}{postId && <> <a href={`/scopes/${id}/posts/${encodeURIComponent(postId)}`}>Back to the post</a></>}</Notice>}
    {availability.status === "BUSY" && <Notice title="Reports are being written">As many as allowed are in progress. You can ask for another when one is done.</Notice>}
    {room && <p className="row"><strong>AI allowance</strong><Badge tone={room.tone}>{room.state}</Badge><span className="muted small">{room.text}</span></p>}
    {open && <div className="grid-2">
      <Card title="Explain a post" id="post">{!posts.ok && !postId ? <p>The posts could not be loaded. Reload the page to try again.</p> : choices.length === 0 && !postId ? <p className="muted">There are no posts to explain yet.</p> : <ActionForm endpoint={`${base}/reports`} label="Request post report" done={DONE} messages={REFUSED}>
        <label className="field">Post<select className="input" name="postId" required defaultValue={postId ?? ""}>{!postId && <option value="" disabled>Choose a post</option>}
          {postId && !choices.some((post) => post.postId === postId) && <option value={postId}>The post you came from</option>}
          {choices.map((post) => <option key={post.postId} value={post.postId}>{postName(post)}{label(post.accountId) ? `, ${label(post.accountId)}` : ""}</option>)}</select></label>
        <ObservationKey name="requestIdentity" /></ActionForm>}</Card>
      <Card title="Explain a period" id="period">{!accounts.ok ? <p>The accounts could not be loaded. Reload the page to try again.</p> : names.length === 0 ? <p className="muted">There are no accounts to explain yet.</p> : <ActionForm endpoint={`${base}/reports`} label="Request account report" done={DONE} messages={REFUSED}>
        <label className="field">Account<select className="input" name="accountId" required defaultValue={selection.accountId ?? names[0]!.accountId}>{names.map((account) => <option key={account.accountId} value={account.accountId}>{account.label}</option>)}</select></label>
        <div className="fields"><label className="field">From (UTC)<input className="input" type="date" name="from" required min="2000-01-01" defaultValue={selection.fromDate} /></label><label className="field">To (UTC)<input className="input" type="date" name="to" required min="2000-01-01" defaultValue={selection.toDate} /></label></div>
        <ObservationKey name="requestIdentity" /></ActionForm>}</Card>
    </div>}
    {open && <p className="muted small">Only counts, times and comparisons are sent: no names, links, post text or ids. Accounts with data collected from a platform are not eligible. {personal ? "Only you can read these reports." : "Everyone in this workspace can read the reports, and all requests share its limits."}</p>}
    {requests.length > 0 && <Card title="In progress and failed"><ul className="people">{requests.map((row) => <Request key={row.requestId} row={row} base={base} open={open} />)}</ul></Card>}
    {reports.length === 0 ? requests.length === 0 && <Empty title="No reports yet">{open ? "Ask for one above. It is stored here when it is ready." : "Reports will be stored here once they are turned on."}</Empty> : <Card title="Stored reports"><ul className="link-list">{reports.map((report) => <li key={report.reportId}><a href={`/scopes/${id}/analyst/${report.reportId}`}><span><strong>{report.subject ? subjectTitle(report.subject) : "Saved analysis"}</strong>{report.subject && subjectRange(report.subject) && <><br /><span className="muted small">{subjectRange(report.subject)}</span></>}</span><span className="muted small">Written {formatAgo(report.generatedAt, now)}{report.provider && ` by ${WRITER_LABEL[report.provider] ?? report.provider}`}</span></a></li>)}</ul></Card>}
    {selection.accountId && <p><a href={`/scopes/${id}/overview?${pageQuery(selection)}`}>Back to the overview</a></p>}
  </div>;
}
