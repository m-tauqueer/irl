"use client";
import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { countersFor } from "@ca/contracts/post-metrics";
import { metricLabel } from "../../../../lib/instagram";
import { formatCount, formatUtc } from "../../../../lib/format";

/** A file with exactly the first format's columns is sent as that format; any other header is read as the second. */
const V1 = ["post_id", "observed_at", "observation_key", "likes", "replies", "reposts", "impressions"];
const formatOf = (content: string): string => {
  const header = (content.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0] ?? "").toLowerCase().split(",").map((name) => name.trim().replace(/^"|"$/g, ""));
  return header.length === V1.length && V1.every((name) => header.includes(name)) ? "irl-import-csv-v1" : "irl-import-csv-v2";
};
const headerFor = (platform: string | undefined): string => ["post_id", "observed_at", "observation_key", ...countersFor(platform ?? "x")].join(",");
const SHOWN = 50;
const WHY: Record<string, string> = {
  COLUMN_COUNT: "the number of columns is wrong", UNKNOWN_POST: "the post is not on this account", POST_INACTIVE: "the post was removed", UNKNOWN_PUBLICATION: "the post has no publication time",
  MISSING_OBSERVED_AT: "the reading time is missing", INVALID_OBSERVED_AT: "the time is not ISO 8601 with a zone", FUTURE_OBSERVED_AT: "the time is in the future", BEFORE_PUBLICATION: "the time is before publication",
  INVALID_KEY: "the key is not valid", INVALID_METRIC: "a count is not valid", NO_METRICS: "no count is given", DUPLICATE_IN_FILE: "the row repeats another row", ALREADY_IMPORTED: "it is already stored", CONFLICTS_WITH_STORED: "a different value is stored under this key",
  WITHDRAWN: "it was imported before and then withdrawn", READING_EXISTS: "a reading for that time is stored already; correct it on the page of the post", UNSUPPORTED_METRIC: "this platform has no such count",
};

interface Preview {
  importId: string;
  counters: string[];
  expiresAt: string;
  summary: { total: number; additions: number; alreadyImported: number; approximateRows: number; rowsWithMissingValues: number; excluded: Array<{ row: number; reason: string; column?: string }> };
  additions: Array<{ row: number; postId: string; observedAt: string; observationKey: string; values: Record<string, string | null> }>;
}

const MESSAGES: Record<string, string> = {
  IMPORT_INVALID: "The file was not accepted. Its first line must name post_id, observed_at, observation_key and at least one count, with at most 1,000 rows and 256 KB.",
  INSUFFICIENT_ROLE: "Only owners and admins can import.",
  CONFLICT: "The check expired or the data changed. Check the file again.",
  NOT_FOUND: "That account or import is not in this scope.",
  UNAUTHENTICATED: "Please sign in again.",
};

/** Preview → review → commit. Text is shown as text; nothing in the file is evaluated. */
export function ImportPanel({ scopeId, accounts }: { scopeId: string; accounts: Array<{ accountId: string; label: string; platform: string }> }) {
  const router = useRouter();
  const outcome = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState("");
  const [problem, setProblem] = useState("");
  const [content, setContent] = useState(`${headerFor(accounts[0]?.platform)}\n`);
  const [accountId, setAccountId] = useState(accounts[0]?.accountId ?? "");
  const [pending, setPending] = useState(false);
  const [acceptExcluded, setAcceptExcluded] = useState(false);

  async function call(path: string, body: unknown): Promise<unknown> {
    const response = await fetch(`/api/v1/scopes/${scopeId}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const result = await response.json().catch(() => ({ code: response.status === 413 ? "IMPORT_INVALID" : "" })) as { code?: string };
    if (!response.ok) throw new Error(MESSAGES[result.code ?? ""] ?? "The import could not be completed. Try again.");
    return result;
  }

  async function check(restoreWithdrawn = false) {
    if (pending) return;
    setPending(true); setMessage(""); setProblem(""); setPreview(null); setAcceptExcluded(false);
    try {
      setPreview(await call("imports/preview", { accountId, format: formatOf(content), content, restoreWithdrawn }) as Preview);
    } catch (error) { setProblem(error instanceof Error ? error.message : "The import could not be completed."); }
    finally { setPending(false); }
  }

  async function commit() {
    if (!preview || pending) return;
    setPending(true); setMessage(""); setProblem("");
    try {
      const result = await call(`imports/${preview.importId}/commit`, { expectedAdditions: preview.summary.additions, acceptExcluded }) as { inserted: number; replayed: number };
      setMessage(`Added ${result.inserted} reading${result.inserted === 1 ? "" : "s"}${result.replayed ? ` (${result.replayed} already stored)` : ""}.`);
      setPreview(null);
      outcome.current?.focus();
      router.refresh();
    } catch (error) { setProblem(error instanceof Error ? error.message : "The import could not be completed."); }
    finally { setPending(false); }
  }

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    if (file.size > 256 * 1024) { setProblem(MESSAGES.IMPORT_INVALID!); return; }
    setContent(await file.text()); setPreview(null); setProblem("");
  }
  const excluded = preview?.summary.excluded ?? [];
  const withdrawn = excluded.filter((item) => item.reason === "WITHDRAWN").length;
  const account = accounts.find((item) => item.accountId === accountId);
  return <section className="card" id="import" aria-labelledby="import-title">
    <h2 id="import-title">Import readings</h2>
    <p className="muted">Check a CSV first, then store it. Nothing is stored by the check. A blank count is missing, not 0; a value such as 1.2K stays approximate. Imported values are marked self-reported.</p>
    <details className="more"><summary>File format</summary><p>First line for this account: <code>{headerFor(account?.platform)}</code></p><p>Leave out the counts you do not have. The key is any name of your own for the row; the same key is never stored twice. Times are ISO 8601 with a zone, such as 2026-10-07T10:00:00Z. For Instagram, comments go under replies, and views are not impressions. Each post page shows its <code>post_id</code>. At most 1,000 rows and 256 KB.</p></details>
    <form className="form" onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void check(); }}>
      <div className="fields"><label className="field">Account<select className="input" disabled={pending} value={accountId} onChange={(event) => {
          const next = accounts.find((item) => item.accountId === event.target.value);
          // An untouched first line follows the platform.
          if (content.trim() === headerFor(account?.platform)) setContent(`${headerFor(next?.platform)}\n`);
          setAccountId(event.target.value); setPreview(null);
        }}>{accounts.map((item) => <option key={item.accountId} value={item.accountId}>{item.label}</option>)}</select></label>
        <label className="field">CSV file<input className="input" type="file" disabled={pending} accept=".csv,text/csv" onChange={choose} /></label></div>
      <label className="field">Rows<textarea className="input" required disabled={pending} rows={6} value={content} spellCheck={false} onChange={(event) => { setContent(event.target.value); setPreview(null); }} /></label>
      <button type="submit" className="btn" aria-disabled={pending}>{pending && !preview ? "Checking…" : "Check file"}</button>
    </form>
    <div ref={outcome} tabIndex={-1} role="status" aria-live="polite">{problem && <p className="form-bad">{problem}</p>}{message && <p className="form-good">{message}</p>}
      {preview && <p><strong>{preview.summary.additions} of {preview.summary.total} rows can be added to {account?.label}.</strong> {preview.summary.alreadyImported} already stored, {excluded.length} left out, {preview.summary.approximateRows} with approximate values, {preview.summary.rowsWithMissingValues} with missing values.</p>}</div>
    {preview && <div className="stack-tight">
      {preview.additions.length > 0 && <div className="table-wrap" tabIndex={0} role="region" aria-label="Rows to add"><table className="table"><thead><tr><th scope="col">Row</th><th scope="col">Post</th><th scope="col">Read</th>{preview.counters.map((name) => <th key={name} scope="col" className="right">{metricLabel(account?.platform, name)}</th>)}</tr></thead>
        <tbody>{preview.additions.slice(0, SHOWN).map((row) => <tr key={row.row}><td>{row.row}</td><td><code>{row.postId.slice(0, 8)}</code></td><td>{formatUtc(row.observedAt)}</td>{preview.counters.map((name) => <td key={name} className="right">{row.values[name] ? formatCount(row.values[name]) : <span className="muted">missing</span>}</td>)}</tr>)}</tbody></table></div>}
      {preview.additions.length > SHOWN && <p className="muted">Showing {SHOWN} of {preview.additions.length}. All of them are added.</p>}
      {excluded.length > 0 && <><h3>Rows left out</h3><ul>{excluded.slice(0, SHOWN).map((item, index) => <li key={index}>Row {item.row}: {WHY[item.reason] ?? item.reason.toLowerCase().replaceAll("_", " ")}{item.column ? ` (${item.column})` : ""}</li>)}</ul>
        {excluded.length > SHOWN && <p className="muted">And {excluded.length - SHOWN} more.</p>}
        {withdrawn > 0 && <div><button type="button" className="btn" aria-disabled={pending} onClick={() => void check(true)}>Bring back {withdrawn} withdrawn {withdrawn === 1 ? "row" : "rows"}</button></div>}
        {preview.summary.additions > 0 && <label className="check"><input type="checkbox" checked={acceptExcluded} onChange={(event) => setAcceptExcluded(event.currentTarget.checked)} /> Add the valid rows without the ones left out</label>}</>}
      {preview.summary.additions > 0 && <div><button type="button" className="btn btn-primary" onClick={commit} aria-disabled={pending} disabled={excluded.length > 0 && !acceptExcluded}>{pending ? "Adding…" : `Add ${preview.summary.additions} row${preview.summary.additions === 1 ? "" : "s"}`}</button></div>}
    </div>}
  </section>;
}
