import { canManage, load, type ScopeDetail } from "../../../../lib/api";
import { loadAccounts, type AccountView } from "../../../../lib/accounts";
import { METRIC_LABEL, formatCount } from "../../../../lib/format";
import { InstagramNotes } from "../../../instagram-notes";
import { PLATFORM_LABEL, PURPOSE_LABEL, failureText } from "../../../../lib/health";
import { LINKEDIN_HANDLE_HINT, linkedInCollectionText, linkedInKindText } from "../../../../lib/linkedin";
import { LinkedInMetricHelp } from "../../../linkedin-help";
import { ActionForm } from "../../../action-form";
import { AddFollowersForm, AddPostForm } from "../../../entry-forms";
import { ObservationKey } from "../../../observation-key";
import { Badge, Card, Empty, Notice, PageHead, Time } from "../../../ui";
import { Unavailable } from "../../../unavailable";
import { ImportPanel } from "./import-panel";

interface ManualPost { postId: string; accountId: string; title: string | null; onPlatform: boolean; deletionState: string }
interface Review { reviewId: string; accountId: string; targetAccountId: string; matchedPosts: number; followerReadings: number }

export const metadata = { title: "Accounts" };
const ALLOWANCE: Record<string, string> = { AVAILABLE: "Available", EXHAUSTED: "Used up", EXPIRED: "Expired", PAID_DISABLED: "Paid use is off", STOPPED: "Stopped: X asked for payment", UNSET: "Not set by the operator" };
const CREDENTIAL: Record<string, string> = { USABLE: "Saved", REAUTH: "Needs authorization again", REVOKED: "Revoked", NONE: "None saved" };
const MISSING: Record<string, string> = { discovery: "Finding new posts", impressions: "Impressions", followers: "Followers", replies: "Reading replies" };
const CHECKED = { upgraded: "X confirmed the profile. Collection starts by itself.", reconnected: "X confirmed the same profile. Collection starts again.", review_required: "Another account here already has this profile. Decide below what happens." };
const CHECK_REFUSED = {
  VALIDATION_ERROR: "A post could not be matched. Only your own five newest posts can be, without replies and reposts. Nothing was changed.",
  ACCOUNT_OWNERSHIP_CONFLICT: "The login belongs to a profile that cannot be connected here. Nothing was changed.",
  REAUTH_REQUIRED: "The saved login has ended or was refused. Connect X again.",
  BUDGET_EXHAUSTED: "Not asked, or not answered: the free allowance for X is used up, stopped or not recorded, or an earlier call must be counted first. The operator can see which.",
  COOLDOWN_ACTIVE: "This was checked a moment ago. Try again after the pause the operator set.",
  SERVICE_UNAVAILABLE: "X did not answer. If the request was sent, it counts, and the operator must release the next one.",
};
const REFRESHED = { QUEUED: "Refresh queued. New counts appear after the source answers.", COALESCED: "A refresh is already running for this account. No extra request was counted.", REPLAYED: "This request was already accepted." };

function AccountCard({ account, scopeId, manages, connectable, checkable, matches, reviewing }: {
  account: AccountView; scopeId: string; manages: boolean; /** The operator has configured this platform's login. */ connectable: boolean; /** The operator allows asking X whose login was saved. */ checkable: boolean;
  /** Posts entered by hand that a check can match. */ matches: ManualPost[]; /** This account waits for a decision in the review list. */ reviewing: boolean;
}) {
  const { health, status } = account;
  const endpoint = `/api/v1/scopes/${scopeId}/accounts/${account.accountId}`;
  const manual = account.connectionStatus === "MANUAL_ONLY";
  const linkedIn = account.platform === "linkedin";
  const source = status?.source;
  const counts = source?.postCountsWith ?? "POST_METRICS";
  const flying = status?.purposes.some((item) => item.purpose === counts && item.inFlight);
  const ran = status?.purposes.filter((item) => (item.lastAttemptAt || item.nextRunAt) && (counts === "POST_METRICS" || item.purpose !== "POST_METRICS")) ?? [];
  const ended = account.identityStatus === "VERIFIED" && (account.connectionStatus === "REAUTH_REQUIRED" || account.connectionStatus === "DISCONNECTED");
  const pending = account.platform === "x" && account.loginPending && (manual || ended);
  return <section className="card account-card" aria-labelledby={`account-${account.accountId}`}>
    <div className="card-head"><div><h2 id={`account-${account.accountId}`}>{account.label}</h2><p className="muted small">{PLATFORM_LABEL[account.platform] ?? account.platform}, {account.identityStatus === "VERIFIED" ? "verified profile" : "not a verified profile"}{linkedIn && `, ${linkedInKindText(account.displayHandle)}`}</p></div>
      <div className="row">{flying && <Badge icon="clock">Refresh queued</Badge>}<Badge tone={health.tone}>{health.label}</Badge></div></div>
    <p>{health.detail}{status?.heldUntil && health.label === "On hold" && <> Collection can resume after <Time at={status.heldUntil} />.</>}</p>
    <dl className="facts">
      {manual ? <div><dt>Last manual entry</dt><dd><Time at={account.lastManualEntryAt} /></dd></div> : <>
        <div><dt>Newest post counts</dt><dd><Time at={status?.lastPostObservationAt} fallback="none" /></dd></div>
        <div><dt>Newest follower count</dt><dd><Time at={status?.lastFollowerObservationAt} fallback="none" /></dd></div></>}
      <div><dt>Saved login</dt><dd>{CREDENTIAL[account.credentialHealth] ?? account.credentialHealth}</dd></div>
      {source?.state === "AVAILABLE" && <div><dt>Provides</dt><dd>{source.provides.map((name) => METRIC_LABEL[name] ?? name).join(", ")}</dd></div>}
      {source && source.missing.length > 0 && <div><dt>Does not provide</dt><dd>{source.missing.map((name) => MISSING[name] ?? name).join(", ")}</dd></div>}
    </dl>
    {account.platform === "instagram" && <InstagramNotes />}
    {linkedIn && manual && <p className="muted">{linkedInCollectionText(account.displayHandle)}</p>}
    {linkedIn && <LinkedInMetricHelp />}
    {ran.length > 0 && <details className="more"><summary>Collection runs</summary><div className="table-wrap" tabIndex={0} role="region" aria-label={`Collection runs of ${account.label}`}><table className="table"><thead><tr><th scope="col">What</th><th scope="col">Last success</th><th scope="col">Last attempt</th><th scope="col">Next planned</th></tr></thead><tbody>
      {ran.map((item) => <tr key={item.purpose}><td>{item.purpose === "DISCOVERY" && counts === "DISCOVERY" ? "New posts and counts" : PURPOSE_LABEL[item.purpose]}</td><td><Time at={item.lastSuccessAt} /></td><td><Time at={item.lastAttemptAt} />{item.lastOutcome === "FAILED" && <span className="reason">failed: {failureText(item.lastFailureReason)}</span>}{item.lastOutcome === "PARTIAL" && <span className="reason">partly stored</span>}</td><td>{account.connectionStatus === "ACTIVE" && source?.state === "AVAILABLE" ? <Time at={item.nextRunAt} fallback="not planned" /> : "stopped"}</td></tr>)}</tbody></table></div></details>}
    <div className="row sub">
      {health.refreshable && <ActionForm endpoint={`${endpoint}/refresh`} label="Refresh now" subject={account.label} variant="default" done={REFRESHED} resetOnDone messages={{ BUDGET_EXHAUSTED: "The refresh allowance for this scope or installation is used up. Nothing was requested." }}><ObservationKey name="requestIdentity" /></ActionForm>}
      {!health.refreshable && !manual && <p className="muted">Refresh is off: {health.label.toLowerCase()}.</p>}
      {manages && manual && account.credentialHealth === "NONE" && !connectable && !linkedIn && <p className="muted">Connecting {PLATFORM_LABEL[account.platform] ?? account.platform} is not set up on this installation. Manual entry works without it.</p>}
      {manages && connectable && !reviewing && account.platform === "x" && ((manual && account.credentialHealth === "NONE") || ended || pending) && <a className="btn" href={`${endpoint.replace(`/accounts/${account.accountId}`, "")}/oauth/x/start?accountId=${account.accountId}`}>{ended || pending ? "Connect X again" : "Connect X"}<span className="sr-only">: {account.label}</span></a>}
      {manages && (account.credentialHealth === "USABLE" || (account.identityStatus === "VERIFIED" && account.connectionStatus !== "DISCONNECTED")) && <ActionForm endpoint={`${endpoint}/disconnect`} label="Disconnect" subject={account.label} variant="danger" done="Disconnected. History is kept." confirm="Collection stops and the saved login is revoked. Stored history stays in this scope." />}
    </div>
    {manages && pending && !reviewing && (checkable
      ? <ActionForm endpoint={`${endpoint}/verify`} label="Check this login" subject={account.label} variant="default" done={CHECKED} messages={CHECK_REFUSED} confirm="This asks X once whose login it is, and uses a little of the free X allowance the operator recorded.">
        {manual && matches.length > 0 && <details className="more"><summary>Match posts you entered by hand</summary><p className="hint">Optional. Without it, a post found on X appears next to the one you entered. Matching asks X a second time.</p><div className="fields">
          {matches.map((post) => <label className="field" key={post.postId}>X address of “{post.title}”<input className="input" name={`post.${post.postId}`} maxLength={300} autoComplete="off" inputMode="url" /></label>)}</div></details>}
      </ActionForm>
      : <p className="muted">The login is saved. Checking whose it is stays off until the operator allows reading X.</p>)}
    {manages && ended && !account.loginPending && !connectable && <p className="muted">Connecting {PLATFORM_LABEL[account.platform] ?? account.platform} is not set up on this installation. History stays readable.</p>}
    {!manages && (account.connectionStatus === "REAUTH_REQUIRED" || account.connectionStatus === "DISCONNECTED") && <p className="muted">An owner or admin manages this connection.</p>}
    {manages && account.connectionStatus !== "DELETING" && <div className="sub">
      <details className="more" open={manual && !account.lastManualEntryAt}><summary>Add a post</summary><AddPostForm endpoint={endpoint} platform={account.platform} /></details>
      {!source?.provides.includes("followers") && <details className="more"><summary>Add a follower count</summary><AddFollowersForm endpoint={endpoint} subject={account.label} correctHref={`/scopes/${scopeId}/audience?accountId=${account.accountId}&correct=`} /></details>}
      {manual && <details className="more"><summary>Rename</summary><ActionForm endpoint={`${endpoint}/rename`} label="Save name" subject={account.label} variant="default" done="Renamed." platform={account.platform} insist={{ LIKELY_DUPLICATE: { question: "Use the same name anyway?", field: "allowDuplicate" } }}>
        <label className="field">Handle or profile address<input className="input" name="displayHandle" required maxLength={300} autoComplete="off" defaultValue={account.displayHandle ?? account.displayName ?? ""} /></label></ActionForm></details>}
    </div>}
  </section>;
}

export default async function AccountsPage({ params, searchParams }: { params: Promise<{ scopeId: string }>; searchParams: Promise<{ x?: string }> }) {
  const { scopeId } = await params;
  const { x } = await searchParams;
  const id = encodeURIComponent(scopeId);
  const [scope, loaded] = await Promise.all([load<ScopeDetail>(`/scopes/${id}`), loadAccounts(scopeId, new Date())]);
  if (!scope.ok) return <Unavailable code={scope.code} title="Accounts" />;
  if (!loaded.ok) return <Unavailable code={loaded.code} title="Accounts" />;
  const manages = canManage(scope.data.role);
  const { accounts, collection } = loaded.data;
  const checkable = collection?.checkable.x === true;
  const [reviewed, listed] = await Promise.all([
    load<Review[]>(`/scopes/${id}/account-reviews`),
    manages && checkable && accounts.some((account) => account.loginPending && account.connectionStatus === "MANUAL_ONLY") ? load<ManualPost[]>(`/scopes/${id}/posts`) : null,
  ]);
  const reviews = reviewed.ok ? reviewed.data : [];
  const byHand = listed?.ok ? listed.data.filter((post) => post.title !== null && !post.onPlatform && post.deletionState === "ACTIVE") : [];
  const named = (accountId: string) => accounts.find((account) => account.accountId === accountId)?.label ?? "an account";
  return <div className="stack">
    <PageHead title="Accounts" actions={manages && accounts.length > 0 ? <div className="row"><a className="btn btn-primary" href={`/scopes/${id}/update`}>Update counts</a><a className="btn" href="#add-account">Add account</a></div> : undefined}>{manages ? "Connections, collection health and manual entry for this scope." : "Members see account health and can ask for a refresh. Owners and admins manage connections and manual entry."}</PageHead>
    {x === "pending" && <Notice tone="good" title="X login saved">The profile has not been read and no posts were downloaded. {checkable ? "Use “Check this login” on the account to finish." : "Manual entry still works."}</Notice>}
    {accounts.length === 0 && <Empty title="No accounts yet">{manages ? "Add one by hand below. You can enter counts right away; connecting X is a separate step." : "An owner or admin can add the first one."}</Empty>}
    {accounts.length > 0 && <div className="grid-cards">{accounts.map((account) => <AccountCard key={account.accountId} account={account} scopeId={id} manages={manages} connectable={collection?.connectable[account.platform] === true}
      checkable={checkable} reviewing={reviews.some((review) => review.accountId === account.accountId)} matches={byHand.filter((post) => post.accountId === account.accountId).slice(0, 5)} />)}</div>}
    {reviews.length > 0 && <Card title="Two accounts, one profile">{reviews.map((review) => <div className="stack-tight" key={review.reviewId}>
      <p>X says the login saved on {named(review.accountId)} belongs to the profile that {named(review.targetAccountId)} already has. {review.matchedPosts === 0 ? "No posts were matched, so none would be copied." : `${review.matchedPosts} matched ${review.matchedPosts === 1 ? "post" : "posts"} can be copied over with their counts, still marked as self-reported.`}{review.followerReadings > 0 && ` Its ${review.followerReadings} follower ${review.followerReadings === 1 ? "count is" : "counts are"} copied too, except for times the other account has its own count for.`} Either way the extra login is removed and nothing is deleted.</p>
      {manages ? <div className="row">
        <ActionForm endpoint={`/api/v1/scopes/${id}/account-reviews/${review.reviewId}/decide`} label={review.followerReadings > 0 ? "Copy posts and followers" : "Copy matched posts"} subject={named(review.accountId)} variant="default" done="Decided. What was copied is now on the connected account; the originals stay on the other one."><input type="hidden" name="decision" value="approve" /></ActionForm>
        <ActionForm endpoint={`/api/v1/scopes/${id}/account-reviews/${review.reviewId}/decide`} label="Keep separate" subject={named(review.accountId)} variant="default" done="Decided. The two stay separate."><input type="hidden" name="decision" value="reject" /></ActionForm></div> : <p className="muted">An owner or admin decides this.</p>}
    </div>)}</Card>}
    {manages && <Card title="Add an account by hand" id="add-account"><p className="muted">This downloads nothing and does not claim the profile. Counts are then entered or imported.</p>
      <ActionForm endpoint={`/api/v1/scopes/${id}/accounts`} label="Add account" done="Account added." resetOnDone insist={{ LIKELY_DUPLICATE: { question: "Add another one?", field: "allowDuplicate" } }}><div className="fields">
        <label className="field">Platform<select className="input" name="platform" defaultValue="x">{Object.entries(PLATFORM_LABEL).filter(([value]) => value !== "reddit").map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label className="field">Handle or profile address<input className="input" name="displayHandle" required maxLength={300} autoComplete="off" aria-describedby="handle-hint" /></label></div><p id="handle-hint" className="muted small">Type a handle or paste the address of the profile. {LINKEDIN_HANDLE_HINT}</p></ActionForm></Card>}
    {manages && accounts.length > 0 && <ImportPanel scopeId={id} accounts={accounts.map(({ accountId, label, platform }) => ({ accountId, label, platform }))} />}
    {collection && accounts.length > 0 && <Card title="Provider usage in this scope"><dl className="facts">
      <div><dt>X allowance for this installation</dt><dd>{ALLOWANCE[collection.allowance.x ?? ""] ?? "Unknown"}</dd></div>
      <div><dt>Estimated units used</dt><dd className="num">{formatCount(collection.usage.confirmedEstimatedUnits)}</dd></div>
      <div><dt>Units the provider reported</dt><dd className="num">{collection.usage.confirmedWithoutProviderReport > 0 ? `${formatCount(collection.usage.providerReportedUnits)}; ${collection.usage.confirmedWithoutProviderReport} calls not reported` : formatCount(collection.usage.providerReportedUnits)}</dd></div>
      <div><dt>Reserved or uncertain</dt><dd className="num">{formatCount(collection.usage.pendingUnits)} reserved, {formatCount(collection.usage.uncertainUnits)} uncertain</dd></div></dl></Card>}
  </div>;
}
