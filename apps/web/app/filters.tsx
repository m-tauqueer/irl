"use client";
import { useState } from "react";
import type { Selection } from "../lib/range";

/** Account and range filters. A plain GET form, so the choice is in the address and survives a refresh or a shared link. */
export function Filters({ selection, accounts, allAccounts = true, extra = {} }: { selection: Selection; accounts: Array<{ accountId: string; label: string }>; allAccounts?: boolean; extra?: Record<string, string> }) {
  const [range, setRange] = useState(selection.range);
  return <form method="get" className="filters" aria-label="Filters">
    {Object.entries(extra).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
    <label className="field">Range<select className="input" name="range" value={range} onChange={(event) => setRange(event.target.value)}>
      <option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last 365 days</option><option value="custom">Choose dates</option></select></label>
    {range === "custom" && <><label className="field">From (UTC)<input className="input" type="date" name="from" required defaultValue={selection.fromDate} min="2000-01-01" /></label>
      <label className="field">To (UTC)<input className="input" type="date" name="to" required defaultValue={selection.toDate} min="2000-01-01" /></label></>}
    <label className="field">Account<select className="input" name="accountId" defaultValue={selection.accountId ?? ""}>
      {allAccounts && <option value="">All accounts</option>}
      {accounts.map((account) => <option key={account.accountId} value={account.accountId}>{account.label}</option>)}</select></label>
    <button type="submit" className="btn">Apply</button>
  </form>;
}
