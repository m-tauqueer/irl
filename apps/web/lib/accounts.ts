import { load, type Loaded } from "./api";
import { healthOf, handleOf, type AccountHealth, type AccountStatus, type CollectionStatus, type Health } from "./health";

export interface AccountView extends AccountHealth { label: string; status: AccountStatus | undefined; health: Health }
export interface AccountsView { accounts: AccountView[]; collection: CollectionStatus | null; readAt: Date }

/** Accounts of one scope with their collection state. The status can fail on its own; the accounts still show. */
export async function loadAccounts(scopeId: string, now: Date): Promise<Loaded<AccountsView>> {
  const base = `/scopes/${encodeURIComponent(scopeId)}`;
  const [accounts, collection] = await Promise.all([load<AccountHealth[]>(`${base}/accounts`), load<CollectionStatus>(`${base}/collection-status`)]);
  if (!accounts.ok) return accounts;
  const status = collection.ok ? collection.data : null;
  return { ok: true, data: { collection: status, readAt: now, accounts: accounts.data.map((account) => {
    const own = status?.accounts.find((item) => item.accountId === account.accountId);
    return { ...account, label: handleOf(account), status: own, health: healthOf(account, own, now, status?.allowance[account.platform], status?.outboundHeld) };
  }) } };
}
