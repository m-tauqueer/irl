"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

const FORMAT = "irl-import-csv-v1";
const HEADER = "post_id,observed_at,observation_key,likes,replies,reposts,impressions";

interface Preview {
  importId: string;
  expiresAt: string;
  summary: { total: number; additions: number; alreadyImported: number; approximateRows: number; rowsWithMissingValues: number; excluded: Array<{ row: number; reason: string; column?: string }> };
  additions: Array<{ row: number; postId: string; observedAt: string; observationKey: string; values: Record<string, string | null> }>;
}

const MESSAGES: Record<string, string> = {
  IMPORT_INVALID: "The file was not accepted. Use the irl-import-csv-v1 columns, at most 1,000 rows and 256 KB.",
  INSUFFICIENT_ROLE: "Only owners and admins can import.",
  CONFLICT: "The preview changed or expired. Preview the file again.",
  NOT_FOUND: "That account or import is not in this scope.",
  UNAUTHENTICATED: "Please sign in again.",
};

/** Preview → review → commit. Text is shown as text; nothing in the file is evaluated. */
export function ImportPanel({ scopeId, accounts }: { scopeId: string; accounts: Array<{ accountId: string; label: string }> }) {
  const router = useRouter();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [acceptExcluded, setAcceptExcluded] = useState(false);

  async function call(path: string, body: unknown): Promise<unknown> {
    const response = await fetch(`/api/v1/scopes/${scopeId}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const result = await response.json().catch(() => ({ code: response.status === 413 ? "IMPORT_INVALID" : "" })) as { code?: string };
    if (!response.ok) throw new Error(MESSAGES[result.code ?? ""] ?? "The import could not be completed. Try again.");
    return result;
  }

  async function submitPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true); setMessage(""); setPreview(null); setAcceptExcluded(false);
    try {
      setPreview(await call("imports/preview", { accountId: form.get("accountId"), format: FORMAT, content: form.get("content") }) as Preview);
    } catch (error) { setMessage(error instanceof Error ? error.message : "The import could not be completed."); }
    finally { setPending(false); }
  }

  async function commit() {
    if (!preview) return;
    setPending(true); setMessage("");
    try {
      const result = await call(`imports/${preview.importId}/commit`, { expectedAdditions: preview.summary.additions, acceptExcluded }) as { inserted: number; replayed: number };
      setMessage(`Imported ${result.inserted} observation${result.inserted === 1 ? "" : "s"}${result.replayed ? ` (${result.replayed} already stored)` : ""}.`);
      setPreview(null);
      router.refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "The import could not be completed."); }
    finally { setPending(false); }
  }

  const excluded = preview?.summary.excluded ?? [];
  return <section className="card" id="import">
    <h2>Import observations</h2>
    <p className="muted">CSV with the header <code>{HEADER}</code>. Times are ISO 8601 with a zone. A blank count is missing, not zero; a value such as 1.2K stays approximate. Imported values are self-reported.</p>
    <form onSubmit={submitPreview}>
      <label>Account<select name="accountId" required>{accounts.map((account) => <option key={account.accountId} value={account.accountId}>{account.label}</option>)}</select></label>
      <label>CSV<textarea name="content" required rows={6} defaultValue={`${HEADER}\n`} /></label>
      <button type="submit" disabled={pending}>{pending && !preview ? "Checking…" : "Preview"}</button>
    </form>
    {preview && <div className="stack">
      <p role="status">{preview.summary.total} rows: {preview.summary.additions} to add, {preview.summary.alreadyImported} already stored, {excluded.length} excluded. {preview.summary.approximateRows} approximate, {preview.summary.rowsWithMissingValues} with missing values.</p>
      {preview.additions.length > 0 && <table><thead><tr><th>Row</th><th>Post</th><th>Observed at</th><th>Likes</th><th>Replies</th><th>Reposts</th><th>Impressions</th></tr></thead>
        <tbody>{preview.additions.slice(0, 50).map((row) => <tr key={row.row}><td>{row.row}</td><td>{row.postId.slice(0, 8)}</td><td>{row.observedAt}</td>{["likes", "replies", "reposts", "impressions"].map((name) => <td key={name}>{row.values[name] ?? "—"}</td>)}</tr>)}</tbody></table>}
      {preview.additions.length > 50 && <p className="muted">Showing 50 of {preview.additions.length} rows to add; all {preview.additions.length} are committed.</p>}
      {excluded.length > 0 && <>
        <ul>{excluded.slice(0, 50).map((item) => <li key={item.row}>Row {item.row}: {item.reason}{item.column ? ` (${item.column})` : ""}</li>)}</ul>
        {excluded.length > 50 && <p className="muted">And {excluded.length - 50} more excluded rows.</p>}
        <label><input type="checkbox" checked={acceptExcluded} onChange={(event) => setAcceptExcluded(event.currentTarget.checked)} /> Import the {preview.summary.additions} valid rows and leave the excluded rows out</label>
      </>}
      <button type="button" onClick={commit} disabled={pending || preview.summary.additions === 0 || (excluded.length > 0 && !acceptExcluded)}>{pending ? "Importing…" : `Commit ${preview.summary.additions} rows`}</button>
    </div>}
    {message && <p role="status">{message}</p>}
  </section>;
}
