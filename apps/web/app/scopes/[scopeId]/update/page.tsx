import { canManage, load, type ScopeDetail } from "../../../../lib/api";
import { loadAccounts } from "../../../../lib/accounts";
import { Empty, PageHead } from "../../../ui";
import { Unavailable } from "../../../unavailable";
import { QuickUpdateForm, type QuickUpdate } from "./quick-update-form";

export const metadata = { title: "Update counts" };

export default async function UpdatePage({ params, searchParams }: { params: Promise<{ scopeId: string }>; searchParams: Promise<{ accountId?: string }> }) {
  const { scopeId } = await params;
  const asked = (await searchParams).accountId;
  const now = new Date();
  const base = `/scopes/${encodeURIComponent(scopeId)}`;
  const [scope, loaded] = await Promise.all([load<ScopeDetail>(base), loadAccounts(scopeId, now)]);
  if (!scope.ok) return <Unavailable code={scope.code} title="Update counts" />;
  if (!loaded.ok) return <Unavailable code={loaded.code} title="Update counts" />;
  const { accounts } = loaded.data;
  const head = <PageHead title="Update counts">Enter today&apos;s counts for many posts at once.</PageHead>;
  if (!canManage(scope.data.role)) return <div className="stack">{head}<Empty title="Owners and admins enter counts">You can read every stored count on the Posts page.</Empty></div>;
  if (accounts.length === 0) return <div className="stack">{head}<Empty title="No accounts yet" action={<a className="btn btn-primary" href={`${base}/accounts#add-account`}>Add an account</a>}>Add an account and its first post, then come back.</Empty></div>;
  // Accounts kept by hand first: the others get their counts by themselves.
  const chosen = asked ?? (accounts.find((account) => account.connectionStatus === "MANUAL_ONLY") ?? accounts[0]!).accountId;
  const listed = await load<QuickUpdate>(`${base}/accounts/${encodeURIComponent(chosen)}/quick-update`);
  return <div className="stack">{head}
    {accounts.length > 1 && <form method="get" className="filters" aria-label="Account"><label className="field">Account<select className="input" name="accountId" defaultValue={chosen}>{accounts.map((account) => <option key={account.accountId} value={account.accountId}>{account.label}</option>)}</select></label><button type="submit" className="btn">Show</button></form>}
    {!listed.ok ? <Unavailable code={listed.code} title="Posts could not be listed" section /> : listed.data.posts.length === 0
      ? <Empty title="No posts on this account" action={<a className="btn btn-primary" href={`${base}/accounts`}>Add a post</a>}>Posts you add or collect appear here, newest first.</Empty>
      : <QuickUpdateForm key={chosen} base={base} data={listed.data} />}
  </div>;
}
