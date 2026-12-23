import { loadAccounts } from "../../../../lib/accounts";
import { postName } from "../../../../lib/analytics";
import { load, type ScopeDetail } from "../../../../lib/api";
import { formatAgo } from "../../../../lib/format";
import { pageQuery, selectionFrom } from "../../../../lib/range";
import { WRITER_LABEL, failureOf, offText, subjectRange, subjectTitle, type ReportOverview, type ReportRequestRow } from "../../../../lib/reports";
import { ActionForm } from "../../../action-form";
import { ObservationKey } from "../../../observation-key";
import { Badge, Card, Empty, Notice, PageHead, Time } from "../../../ui";
import { Unavailable } from "../../../unavailable";
import { ReportProgress } from "./progress";

export const metadata = { title: "AI Analyst" };
const DONE = { QUEUED: "Report requested. It appears below when it is ready.", COALESCED: "This report is already being written. No extra request was counted.", CACHED: "This report is already stored below. Nothing new was requested.", REPLAYED: "This request was already accepted." };
const REFUSED = {
  AI_POLICY_BLOCKED: "Not requested. This account holds data collected from the platform, which may not be sent to a model. Accounts with only hand-entered or imported counts can have reports.",
  AI_NO_EVIDENCE: "Not requested. There is no exact count to explain for this choice. For an account, try a longer period or one with its readings in it.",
  AI_BUSY: "Not requested. As many reports as allowed are being written now. Try again when one is done.",
  BUDGET_EXHAUSTED: "Not requested. The AI usage limit does not leave room for another report.",
  CAPABILITY_UNAVAILABLE: "Not requested. AI reports are off on this installation.",
  VALIDATION_ERROR: "Not requested. Choose a period of 1 to 366 days, or a shorter one if the account has very many posts.",
};
type Reason = "COLLECTED_DATA" | "NO_EXACT_COUNT" | null;
interface Choices { accounts: Array<{ id: string; reason: Reason }>; posts: Array<{ id: string; accountId: string; name: string | null; externalPostId: string | null; text: string | null; reason: Reason }>; morePosts: number }
const CANNOT: Record<Exclude<Reason, null>, string> = { COLLECTED_DATA: "holds data collected from the platform, which may not be sent to a model", NO_EXACT_COUNT: "has no exact count to explain yet" };
type Query = Record<string, string | string[] | undefined>;

function Request({ row, base, open }: { row: ReportRequestRow; base: string; open: boolean }) {
  const failed = row.state === "FAILED" ? failureOf(row.failure) : null;
  const { subject } = row;
  return <li><div><strong>{subjectTitle(subject)}</strong><span className="muted small">{subjectRange(subject)}{subjectRange(subject) && ". "}Asked for <Time at={row.requestedAt} />{row.mine ? " by you" : " by someone in this workspace"}.</span>{failed && <span>{failed.text}</span>}</div>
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
  const [scope, loaded, accounts, choices] = await Promise.all([load<ScopeDetail>(`/scopes/${id}`), load<ReportOverview>(`/scopes/${id}/reports`), loadAccounts(scopeId, now), load<Choices>(`/scopes/${id}/report-choices`)]);
  if (!scope.ok) return <Unavailable code={scope.code} title="AI Analyst" />;
  if (!loaded.ok) return <Unavailable code={loaded.code} title="AI Analyst" />;
  const { availability, writer, requests, reports } = loaded.data;
  const open = availability.status !== "OFF";
  const names = accounts.ok ? accounts.data.accounts : [];
  const found = choices.ok ? choices.data : { accounts: [], posts: [], morePosts: 0 };
  const postOptions = found.posts.map((post) => ({ ...post, title: postName({ postId: post.id, manualKey: post.name, externalPostId: post.externalPostId, text: post.text }) }));
  const ready = postOptions.filter((post) => post.reason === null), uncounted = postOptions.filter((post) => post.reason === "NO_EXACT_COUNT");
  const postId = typeof query.postId === "string" ? query.postId : undefined;
  const asked = postOptions.find((post) => post.id === postId);
  // A post beyond the listed ones can still be asked for; the request itself checks it.
  const chosen = postId && (!asked || asked.reason === null) ? postId : undefined;
  const accountReason = new Map(found.accounts.map((account) => [account.id, account.reason]));
  const readyAccounts = names.filter((account) => !accountReason.get(account.accountId));
  const blockedAccounts = names.filter((account) => accountReason.get(account.accountId));
  const selection = selectionFrom(query, now, 30);
  const askedAccount = names.find((account) => account.accountId === selection.accountId);
  const chosenAccount = readyAccounts.find((account) => account.accountId === selection.accountId) ?? readyAccounts[0];
  const active = requests.filter((row) => row.state !== "FAILED").length;
  const base = `/api/v1/scopes/${id}`;
  const label = (accountId: string) => names.find((account) => account.accountId === accountId)?.label;
  const personal = scope.data.kind === "PERSONAL";
  const off = availability.status === "OFF" ? offText(availability.reason) : null;
  return <div className="stack">
    <PageHead title="AI Analyst">{writer ? <>{WRITER_LABEL[writer.provider] ?? writer.provider} explains stored counts in words. </> : "A model explains stored counts in words. "}Every number is calculated here, without a model.</PageHead>
    <ReportProgress active={active} summary={`${active} report${active === 1 ? "" : "s"} in progress, ${requests.length - active} failed, ${reports.length} stored.`} />
    {off && <Notice title={off.title}>{off.text} All other pages work without it.{(availability.status === "OFF" && (availability.reason === "AI_DISABLED" || availability.reason === "LIVE_DISPATCH_OFF")) && " Nothing is sent to a model."}{postId && <> <a href={`/scopes/${id}/posts/${encodeURIComponent(postId)}`}>Back to the post</a></>}</Notice>}
    {availability.status === "BUSY" && <Notice title="Reports are being written">As many as allowed are in progress. You can ask for another when one is done.</Notice>}
    {open && <div className="grid-2">
      <Card title="Explain a post" id="post">
        {asked?.reason && <Notice tone="warn" title="That post cannot be explained yet">{asked.title} {asked.reason === "COLLECTED_DATA" ? `belongs to an account that ${CANNOT.COLLECTED_DATA}` : CANNOT.NO_EXACT_COUNT}.</Notice>}
        {!choices.ok && !postId ? <p>The posts could not be loaded. Reload the page to try again.</p> : ready.length === 0 && !chosen ? <p className="muted">{postOptions.length === 0 ? "There are no posts to explain yet." : "No post can be explained yet. A post needs at least one exact count that was entered or imported by hand."}</p> : <ActionForm endpoint={`${base}/reports`} label="Request post report" done={DONE} messages={REFUSED}>
        <label className="field">Post<select className="input" name="postId" required defaultValue={chosen ?? ""}>{!chosen && <option value="" disabled>Choose a post</option>}
          {chosen && !ready.some((post) => post.id === chosen) && <option value={chosen}>The post you came from</option>}
          {ready.map((post) => <option key={post.id} value={post.id}>{post.title}{label(post.accountId) ? `, ${label(post.accountId)}` : ""}</option>)}
          {uncounted.length > 0 && <optgroup label="No exact count yet">{uncounted.map((post) => <option key={post.id} value={post.id} disabled>{post.title}{label(post.accountId) ? `, ${label(post.accountId)}` : ""}</option>)}</optgroup>}</select></label>
        <ObservationKey name="requestIdentity" /></ActionForm>}
        {found.morePosts > 0 && <p className="muted small">The newest {postOptions.length} posts are listed. Open an older post and ask from there.</p>}</Card>
      <Card title="Explain a period" id="period">
        {askedAccount && chosenAccount !== askedAccount && <Notice tone="warn" title="That account cannot be explained yet">{askedAccount.label} {CANNOT[accountReason.get(askedAccount.accountId) ?? "NO_EXACT_COUNT"]}.</Notice>}
        {!accounts.ok ? <p>The accounts could not be loaded. Reload the page to try again.</p> : names.length === 0 ? <p className="muted">There are no accounts to explain yet.</p> : !chosenAccount ? <p className="muted">No account can be explained yet.</p> : <ActionForm endpoint={`${base}/reports`} label="Request account report" done={DONE} messages={REFUSED}>
        <label className="field">Account<select className="input" name="accountId" required defaultValue={chosenAccount.accountId}>{readyAccounts.map((account) => <option key={account.accountId} value={account.accountId}>{account.label}</option>)}</select></label>
        <div className="fields"><label className="field">From (UTC)<input className="input" type="date" name="from" required min="2000-01-01" defaultValue={selection.fromDate} /></label><label className="field">To (UTC)<input className="input" type="date" name="to" required min="2000-01-01" defaultValue={selection.toDate} /></label></div>
        <ObservationKey name="requestIdentity" /></ActionForm>}
        {blockedAccounts.length > 0 && <details className="more"><summary>{blockedAccounts.length === 1 ? "1 account is not offered" : `${blockedAccounts.length} accounts are not offered`}</summary><ul>{blockedAccounts.map((account) => <li key={account.accountId}><strong>{account.label}</strong> {CANNOT[accountReason.get(account.accountId)!]}.</li>)}</ul></details>}</Card>
    </div>}
    {open && <p className="muted small">Only counts, times and comparisons are sent: no names, links, post text or ids. Accounts with data collected from a platform are not eligible. {personal ? "Only you can read these reports." : "Everyone in this workspace can read the reports, and all requests share its limits."}</p>}
    {requests.length > 0 && <Card title="In progress and failed"><ul className="people">{requests.map((row) => <Request key={row.requestId} row={row} base={base} open={open} />)}</ul></Card>}
    {reports.length === 0 ? requests.length === 0 && <Empty title="No reports yet">{open ? "Ask for one above. It is stored here when it is ready." : "Reports will be stored here once they are turned on."}</Empty> : <Card title="Stored reports"><ul className="link-list">{reports.map((report) => <li key={report.reportId}><a href={`/scopes/${id}/analyst/${report.reportId}`}><span><strong>{report.subject ? subjectTitle(report.subject) : "Saved analysis"}</strong>{report.subject && subjectRange(report.subject) && <><br /><span className="muted small">{subjectRange(report.subject)}</span></>}</span><span className="muted small">Written {formatAgo(report.generatedAt, now)}{report.provider && ` by ${WRITER_LABEL[report.provider] ?? report.provider}`}</span></a></li>)}</ul></Card>}
    {selection.accountId && <p><a href={`/scopes/${id}/overview?${pageQuery(selection)}`}>Back to the overview</a></p>}
  </div>;
}
