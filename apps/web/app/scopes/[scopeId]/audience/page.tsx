import { canManage, load, type ScopeDetail } from "../../../../lib/api";
import { loadAccounts } from "../../../../lib/accounts";
import { loadFollowers } from "../../../../lib/followers";
import { formatCount, formatHours, formatRate, formatSigned, formatUtc, reasonText } from "../../../../lib/format";
import { pageQuery, selectionFrom } from "../../../../lib/range";
import { CountInput } from "../../../count-fields";
import { AddFollowersForm, RevisionForms } from "../../../entry-forms";
import { Filters } from "../../../filters";
import { FollowerChart } from "../../../follower-chart";
import { Badge, Card, Empty, Notice, PageHead, Stat, Time } from "../../../ui";
import { Unavailable } from "../../../unavailable";

export const metadata = { title: "Audience" };

export default async function AudiencePage({ params, searchParams }: { params: Promise<{ scopeId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { scopeId } = await params;
  const query = await searchParams;
  const now = new Date();
  const base = `/scopes/${encodeURIComponent(scopeId)}`;
  const [scope, loaded] = await Promise.all([load<ScopeDetail>(base), loadAccounts(scopeId, now)]);
  if (!scope.ok) return <Unavailable code={scope.code} title="Audience" />;
  if (!loaded.ok) return <Unavailable code={loaded.code} title="Audience" />;
  const { accounts } = loaded.data;
  if (accounts.length === 0) return <div className="stack"><PageHead title="Audience" /><Empty title="No accounts in this scope" action={<a className="btn" href={`${base}/accounts`}>Accounts</a>}>Follower history starts with the first stored count of an account.</Empty></div>;
  const asked = selectionFrom(query, now, 30);
  // An account from another scope is refused by the API; it is not replaced with one of these.
  const selection = { ...asked, accountId: asked.accountId ?? accounts[0]!.accountId };
  const account = accounts.find((item) => item.accountId === selection.accountId);
  const cursor = typeof query.cursor === "string" ? query.cursor : null;
  const audience = await loadFollowers(scopeId, selection, cursor);
  if (!audience.ok || !account) return <div className="stack"><Unavailable code={audience.ok ? "NOT_FOUND" : audience.code} title="Audience" /></div>;
  const { data } = audience;
  const items = data.observations.items;
  const provides = account.status?.source.provides.includes("followers");
  const manages = canManage(scope.data.role);
  const endpoint = `/api/v1${base}/accounts/${account.accountId}`;
  const here = `${base}/audience?${pageQuery(selection)}`;
  const newest = manages && !cursor ? items.findLast((item) => item.source.trust === "SELF_REPORTED" && item.observedAt === data.end?.observedAt && item.value === data.end.value) : undefined;
  const correct = typeof query.correct === "string" ? query.correct : null;
  const correcting = correct ? items.find((item) => item.snapshotId === correct && item.source.trust === "SELF_REPORTED") : undefined;
  return <div className="stack">
    <PageHead title="Audience" actions={<Badge tone={account.health.tone}>{account.health.label}</Badge>}>Stored follower counts of one account.</PageHead>
    <Filters selection={selection} accounts={accounts} allAccounts={false} />
    {selection.problem && <Notice tone="warn">{selection.problem}</Notice>}
    {manages && correct && (correcting ? <Card title="Correct a follower count" id="correct"><p className="muted">Read <Time at={correcting.observedAt} />. The first value stays on record.</p>
      <RevisionForms endpoint={`${endpoint}/followers/${correcting.snapshotId}`} back={here}><CountInput name="followers" label="Followers" value={correcting.value ?? correcting.display ?? ""} /></RevisionForms></Card>
      : <Notice tone="warn" title="That count is not in this list">It was corrected or withdrawn already, was not entered by hand, or lies outside the chosen range.</Notice>)}
    {account.health.stale && <Notice tone="warn" title={account.health.label}>{account.health.detail} Newest follower count: <Time at={account.status?.lastFollowerObservationAt} fallback="none" />.</Notice>}
    <div className="stats">
      <Stat label="Latest in the range" value={data.end ? formatCount(data.end.value) : null} missing="No count" note={data.end ? <><Time at={data.end.observedAt} />{newest && <> <a href={`${here}&correct=${newest.snapshotId}`}>Fix this number</a></>}</> : reasonText(data.reason)} />
      <Stat label="Net change" value={data.net === null ? null : formatSigned(data.net)} missing="Not measurable" note={data.net === null ? reasonText(data.reason) : <>from {formatCount(data.start!.value)} on <Time at={data.start!.observedAt} /></>} />
      <Stat label="Growth" value={data.growthPercent === null ? null : `${data.growthPercent > 0 ? "+" : ""}${formatRate(data.growthPercent)}%`} missing="Not measurable" note={data.net === null ? reasonText(data.reason) : data.growthPercent === null ? "the starting count was 0" : `in ${formatHours(data.elapsedHours ?? 0)}`} />
      <Stat label="Change per day" value={data.velocityPerHour === null ? null : formatRate(data.velocityPerHour * 24)} missing="Not measurable" note={data.velocityPerHour === null ? reasonText(data.reason) : "Average over the same time"} />
    </div>
    {items.length === 0 ? <Empty title="No follower counts in this range">{account.connectionStatus === "MANUAL_ONLY" ? manages ? "Add the first one below. A second one, later, shows the change." : "An owner or admin can add the first one." : provides ? "The source provides follower counts. Try a longer range." : "This source is not providing follower counts."}</Empty> : <Card title="Followers over time" aside={<span className="muted small">{data.coverage.observations} stored, {data.coverage.exactInstants} exact</span>}>
      {(cursor || data.observations.nextCursor) && <p className="muted small">The chart and table show {items.length} of {data.coverage.observations} readings. The figures above cover the whole range.</p>}
      <FollowerChart items={items} />
      <div className="row">{cursor && <a className="btn" href={`?${pageQuery(selection)}`}>Back to the start</a>}{data.observations.nextCursor && <a className="btn" href={`?${pageQuery(selection, { cursor: data.observations.nextCursor }, true)}`}>Later readings</a>}</div>
      <details className="more"><summary>These readings as a table</summary><div className="table-wrap" tabIndex={0} role="region" aria-label="Stored follower counts"><table className="table"><thead><tr><th scope="col">Read</th><th scope="col" className="right">Followers</th>{manages && <th scope="col">Change</th>}</tr></thead><tbody>
        {items.toReversed().map((item) => <tr key={item.snapshotId}><td><Time at={item.observedAt} /></td><td className="right">{item.value !== null ? formatCount(item.value) : <span className="muted">{item.display ? `About ${item.display}` : "No value"}<span className="reason">{reasonText(item.availability === "PRESENT" ? item.quality : item.availability)}</span></span>}</td>{manages && <td>{item.source.trust === "SELF_REPORTED" ? <a href={`${here}&correct=${item.snapshotId}`}>Correct<span className="sr-only"> the count of {formatUtc(item.observedAt)}</span></a> : <span className="muted">Collected</span>}</td>}</tr>)}</tbody></table></div></details>
    </Card>}
    {manages && !provides && <Card title="Add a follower count" id="add-followers"><p className="muted">Enter the number the profile shows. Counts by hand are marked self-reported and are never mixed with collected ones.</p>
      <AddFollowersForm endpoint={endpoint} correctHref={`${here}&correct=`} /></Card>}
    <Card title="What this page leaves out"><p>Net change only: follows and unfollows are not reported apart, and no follower is credited to a post. Age, gender, location and unique reach are not collected, so they are not shown.</p></Card>
  </div>;
}
