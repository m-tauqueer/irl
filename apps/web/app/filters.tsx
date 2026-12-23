"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Selection } from "../lib/range";

const FOCUS = "irl-filter-focus";
/** Keyboard choice in a closed list fires a change for every arrow key, so it waits for a pause. */
const TYPING_MS = 900;

/**
 * Account and range filters. A plain GET form, so the choice is in the address and survives a refresh or a shared link.
 * With JavaScript a choice applies by itself and the focus returns to the same field; without it there is a button.
 */
export function Filters({ selection, accounts, allAccounts = true, extra = {}, children }: { selection: Selection; accounts: Array<{ accountId: string; label: string }>; allAccounts?: boolean; extra?: Record<string, string>; /** More fields of the same form. */ children?: ReactNode }) {
  const [range, setRange] = useState(selection.chosen);
  const [script, setScript] = useState(false);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const hint = useId();
  useEffect(() => {
    const element = form.current;
    if (!element) return;
    setScript(true);
    let timer: ReturnType<typeof setTimeout> | undefined, typing = false;
    try {
      const name = sessionStorage.getItem(FOCUS);
      sessionStorage.removeItem(FOCUS);
      if (name && document.activeElement === document.body) (element.elements.namedItem(name) as HTMLElement | null)?.focus({ preventScroll: true });
    } catch { /* The focus starts at the top instead. */ }
    const keyboard = () => { typing = true; }, pointer = () => { typing = false; };
    const changed = (event: Event) => {
      const field = event.target as HTMLInputElement | HTMLSelectElement;
      clearTimeout(timer);
      // Choosing "Choose dates" only opens the two date fields.
      if (field.name === "range" && field.value === "custom") return;
      timer = setTimeout(() => { if (element.checkValidity()) element.requestSubmit(); }, typing || field.type === "date" ? TYPING_MS : 0);
    };
    const submitted = () => {
      clearTimeout(timer);
      setBusy(true);
      try { const active = document.activeElement; if (active && element.contains(active) && (active as HTMLInputElement).name) sessionStorage.setItem(FOCUS, (active as HTMLInputElement).name); } catch { /* Not kept. */ }
    };
    // The browser's own change event: a list on choice, a text or date field when it is done.
    element.addEventListener("keydown", keyboard);
    element.addEventListener("pointerdown", pointer);
    element.addEventListener("change", changed);
    element.addEventListener("submit", submitted);
    return () => { clearTimeout(timer); element.removeEventListener("keydown", keyboard); element.removeEventListener("pointerdown", pointer); element.removeEventListener("change", changed); element.removeEventListener("submit", submitted); };
  }, []);
  return <form ref={form} method="get" className="filters" aria-label="Filters" aria-busy={busy} aria-describedby={script ? hint : undefined}>
    {Object.entries(extra).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
    <label className="field">Range<select className="input" name="range" value={range} onChange={(event) => setRange(event.target.value)}>
      <option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last 365 days</option><option value="custom">Choose dates</option></select></label>
    {range === "custom" && <><label className="field">From (UTC)<input className="input" type="date" name="from" required defaultValue={selection.fromDate} min="2000-01-01" /></label>
      <label className="field">To (UTC)<input className="input" type="date" name="to" required defaultValue={selection.toDate} min="2000-01-01" /></label></>}
    <label className="field">Account<select className="input" name="accountId" defaultValue={selection.accountId ?? ""}>
      {allAccounts && <option value="">All accounts</option>}
      {accounts.map((account) => <option key={account.accountId} value={account.accountId}>{account.label}</option>)}</select></label>
    {children}
    {/* Kept but not shown, so Enter still submits a text field. */}
    <button type="submit" className="btn" hidden={script}>Apply</button>
    <p id={hint} className="sr-only" hidden={!script}>Choices apply as soon as you make them.</p>
  </form>;
}
