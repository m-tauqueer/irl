import { canManage, load, type ScopeDetail } from "../../../../lib/api";
import { loadAccounts, type AccountView } from "../../../../lib/accounts";
import { METRIC_LABEL, formatCount } from "../../../../lib/format";
import { InstagramNotes } from "../../../instagram-notes";
import { PLATFORM_LABEL, PURPOSE_LABEL, failureText } from "../../../../lib/health";
import { LINKEDIN_HANDLE_HINT, linkedInCollectionText, linkedInKindText } from "../../../../lib/linkedin";
import { LinkedInMetricHelp } from "../../../linkedin-help";
import { ActionForm } from "../../../action-form";
import { ObservationKey } from "../../../observation-key";
import { Badge, Card, Empty, Notice, PageHead, Time } from "../../../ui";
import { Unavailable } from "../../../unavailable";
import { UtcInput } from "../../../utc-input";
import { ImportPanel } from "./import-panel";

export const metadata = { title: "Accounts" };
const ALLOWANCE: Record<string, string> = { AVAILABLE: "Available", EXHAUSTED: "Used up", EXPIRED: "Expired", PAID_DISABLED: "Paid use is off", UNSET: "Not set by the operator" };
const CREDENTIAL: Record<string, string> = { USABLE: "Saved", REAUTH: "Needs authorization again", REVOKED: "Revoked", NONE: "None saved" };
const MISSING: Record<string, string> = { discovery: "Finding new posts", impressions: "Impressions", followers: "Followers", replies: "Reading replies" };
const REFRESHED = { QUEUED: "Refresh queued. New counts appear after the source answers.", COALESCED: "A refresh is already running for this account. No extra request was counted.", REPLAYED: "This request was already accepted." };

function AccountCard({ account, scopeId, manages, connectable }: { account: AccountView; scopeId: string; manages: boolean; /** The operator has configured this platform's login. */ connectable: boolean }) {
  const { health, status } = account;
  const endpoint = `/api/v1/scopes/${scopeId}/accounts/${account.accountId}`;
  const manual = account.connectionStatus === "MANUAL_ONLY";
  const linkedIn = account.platform === "linkedin";
  const source = status?.source;
  const flying = status?.purposes.some((item) => item.purpose === "POST_METRICS" && item.inFlight);
  const ran = status?.purposes.filter((item) => item.lastAttemptAt || item.nextRunAt) ?? [];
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
      {ran.map((item) => <tr key={item.purpose}><td>{PURPOSE_LABEL[item.purpose]}</td><td><Time at={item.lastSuccessAt} /></td><td><Time at={item.lastAttemptAt} />{item.lastOutcome === "FAILED" && <span className="reason">failed: {failureText(item.lastFailureReason)}</span>}{item.lastOutcome === "PARTIAL" && <span className="reason">partly stored</span>}</td><td>{account.connectionStatus === "ACTIVE" && source?.state === "AVAILABLE" ? <Time at={item.nextRunAt} fallback="not planned" /> : "stopped"}</td></tr>)}</tbody></table></div></details>}
    <div className="row sub">
      {health.refreshable && <ActionForm endpoint={`${endpoint}/refresh`} label="Refresh now" subject={account.label} variant="default" done={REFRESHED} resetOnDone messages={{ BUDGET_EXHAUSTED: "The refresh allowance for this scope or installation is used up. Nothing was requested." }}><ObservationKey name="requestIdentity" /></ActionForm>}
      {!health.refreshable && !manual && <p className="muted">Refresh is off: {health.label.toLowerCase()}.</p>}
      {manages && manual && account.credentialHealth === "NONE" && !connectable && !linkedIn && <p className="muted">Connecting {PLATFORM_LABEL[account.platform] ?? account.platform} is not set up on this installation. Manual entry works without it.</p>}
      {manages && manual && connectable && account.platform === "x" && account.credentialHealth === "NONE" && <a className="btn" href={`${endpoint.replace(`/accounts/${account.accountId}`, "")}/oauth/x/start?accountId=${account.accountId}`}>Connect X<span className="sr-only">: {account.label}</span></a>}
      {manages && (account.credentialHealth === "USABLE" || (account.identityStatus === "VERIFIED" && account.connectionStatus !== "DISCONNECTED")) && <ActionForm endpoint={`${endpoint}/disconnect`} label="Disconnect" subject={account.label} variant="danger" done="Disconnected. History is kept." confirm="Collection stops and the saved login is revoked. Stored history stays in this scope." />}
    </div>
    {manages && account.identityStatus === "VERIFIED" && (account.connectionStatus === "REAUTH_REQUIRED" || account.connectionStatus === "DISCONNECTED") && <Notice title="Reconnecting is not available yet">Authorizing a verified profile again needs the live X check that this installation has not passed. History stays readable meanwhile.</Notice>}
    {!manages && (account.connectionStatus === "REAUTH_REQUIRED" || account.connectionStatus === "DISCONNECTED") && <p className="muted">An owner or admin manages this connection.</p>}
    {manages && <details className="more sub"><summary>Add a post by hand</summary><ActionForm endpoint={`${endpoint}/posts`} label="Add post" messages={{ VALIDATION_ERROR: "Not added. The post must be published after tracking began for this account.", CONFLICT: "A post with this name already exists on this account." }}>
      <div className="fields"><label className="field">Your name for it<input className="input" name="dedupKey" required maxLength={120} autoComplete="off" /><span className="hint">Unique within this account</span></label><UtcInput name="publishedAt" label="Published at" hint="Leave blank if unknown" /></div></ActionForm></details>}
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
  return <div className="stack">
    <PageHead title="Accounts" actions={manages && accounts.length > 0 ? <a className="btn btn-primary" href="#add-account">Add account</a> : undefined}>{manages ? "Connections, collection health and manual entry for this scope." : "Members see account health and can ask for a refresh. Owners and admins manage connections and manual entry."}</PageHead>
    {x === "pending" && <Notice tone="good" title="X login saved">The profile has not been read and no posts were downloaded. Manual entry still works.</Notice>}
    {accounts.length === 0 && <Empty title="No accounts yet">{manages ? "Add one by hand below. You can enter counts right away; connecting X is a separate step." : "An owner or admin can add the first one."}</Empty>}
    {accounts.length > 0 && <div className="grid-cards">{accounts.map((account) => <AccountCard key={account.accountId} account={account} scopeId={id} manages={manages} connectable={collection?.connectable[account.platform] === true} />)}</div>}
    {collection && accounts.length > 0 && <Card title="Provider usage in this scope"><dl className="facts">
      <div><dt>X allowance for this installation</dt><dd>{ALLOWANCE[collection.allowance.x ?? ""] ?? "Unknown"}</dd></div>
      <div><dt>Estimated units used</dt><dd className="num">{formatCount(collection.usage.confirmedEstimatedUnits)}</dd></div>
      <div><dt>Units the provider reported</dt><dd className="num">{collection.usage.confirmedWithoutProviderReport > 0 ? `${formatCount(collection.usage.providerReportedUnits)}; ${collection.usage.confirmedWithoutProviderReport} calls not reported` : formatCount(collection.usage.providerReportedUnits)}</dd></div>
      <div><dt>Reserved or uncertain</dt><dd className="num">{formatCount(collection.usage.pendingUnits)} reserved, {formatCount(collection.usage.uncertainUnits)} uncertain</dd></div></dl></Card>}
    {manages && accounts.length > 0 && <ImportPanel scopeId={id} accounts={accounts.map(({ accountId, label, platform }) => ({ accountId, label, platform }))} />}
    {manages && <Card title="Add an account by hand" id="add-account"><p className="muted">This downloads nothing and does not claim the profile. Counts are then entered or imported.</p>
      <ActionForm endpoint={`/api/v1/scopes/${id}/accounts`} label="Add account" done="Account added." resetOnDone><div className="fields">
        <label className="field">Platform<select className="input" name="platform" defaultValue="x">{Object.entries(PLATFORM_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label className="field">Handle<input className="input" name="displayHandle" required maxLength={80} autoComplete="off" aria-describedby="handle-hint" /></label></div><p id="handle-hint" className="hint">{LINKEDIN_HANDLE_HINT}</p></ActionForm></Card>}
  </div>;
}
