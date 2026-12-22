"use client";
import { useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { FORMAT_NAME, SUPPORTED, localInput, localInstant, refusalText, skipText, type Refusal, type SkipGroup } from "../../../../lib/export-files";
import { formatCount, formatUtc } from "../../../../lib/format";
import { ImportPanel } from "./import-panel";

const MAX_BYTES = 5 * 1024 * 1024;
const COUNTS = ["impressions", "likes", "replies", "reposts"] as const;
const COUNT_NAME = { impressions: "Impressions", likes: "Likes", replies: "Replies", reposts: "Reposts" };
const ROWS = 10;
const TEMPLATE = `data:text/csv;charset=utf-8,${encodeURIComponent("post_id,observed_at,observation_key,likes,replies,reposts,impressions\n")}`;

interface Inspection {
  format: string; platform: string; total: number; posts: number; handles: string[]; oldestPostAt: string | null; newestPostAt: string | null;
  startingWithMention: number; ignoredColumns: string[]; followers: { date: string; value: string } | null; importable: boolean;
}
interface Preview {
  importId: string; trackingSince: string;
  summary: { total: number; newPosts: number; readings: number; alreadyStored: number; withMissingValues: number; skippedRows: number; skipped: SkipGroup[]; readAt: string };
  sample: Array<{ row: number; name: string; publishedAt: string; isNew: boolean; counts: Record<string, string | null> }>;
}
const some = (count: number, one: string, many = `${one}s`) => `${formatCount(count)} ${count === 1 ? one : many}`;

/** Drop a platform's own file, confirm when it was downloaded, review, import. Text from the file is only shown as text. */
export function ExportPanel({ scopeId, accounts }: { scopeId: string; accounts: Array<{ accountId: string; label: string; platform: string }> }) {
  const router = useRouter();
  const outcome = useRef<HTMLDivElement>(null);
  const review = useRef<HTMLHeadingElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  /** Answers to an earlier file or account are dropped. */
  const turn = useRef(0);
  const [accountId, setAccountId] = useState(accounts[0]?.accountId ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [found, setFound] = useState<Inspection | null>(null);
  const [downloaded, setDownloaded] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<"" | "read" | "preview" | "import">("");
  const [problem, setProblem] = useState("");
  const [done, setDone] = useState<{ text: string; accountId: string } | null>(null);
  const [over, setOver] = useState(false);
  const account = accounts.find((item) => item.accountId === accountId);
  // Keyboard and screen reader users land on what just appeared.
  useEffect(() => { if (preview) review.current?.focus(); }, [preview]);
  useEffect(() => { if (done) outcome.current?.focus(); }, [done]);

  async function send<T>(path: string, body: Blob | string): Promise<T> {
    const response = await fetch(`/api/v1/scopes/${scopeId}/${path}`, { method: "POST", headers: { "content-type": typeof body === "string" ? "application/json" : "application/octet-stream" }, body });
    const result = await response.json().catch(() => ({})) as T & Refusal;
    if (!response.ok) throw new Error(refusalText(result));
    return result;
  }
  /** Runs one step; a newer step makes its answer void. */
  async function step(name: "read" | "preview" | "import", work: () => Promise<() => void>) {
    const mine = turn.current += 1;
    setBusy(name); setProblem(""); setDone(null);
    try {
      const apply = await work();
      if (mine === turn.current) apply();
    } catch (error) {
      if (mine === turn.current) setProblem(error instanceof Error && error.name === "Error" ? error.message : refusalText({}));
    } finally { if (mine === turn.current) setBusy(""); }
  }

  function read(chosen: File | null, target: string) {
    setFile(chosen); setFound(null); setPreview(null); setProblem(""); setDone(null);
    if (!chosen) { turn.current += 1; setBusy(""); return; }
    setDownloaded(localInput(chosen.lastModified));
    if (chosen.size > MAX_BYTES) { turn.current += 1; setBusy(""); setProblem(refusalText({ reason: "TOO_LARGE", found: String(MAX_BYTES) })); return; }
    void step("read", async () => {
      const result = await send<Inspection>(`accounts/${target}/export-files/inspect`, new Blob([chosen]));
      return () => setFound(result);
    });
  }
  function drop(event: DragEvent) {
    event.preventDefault(); setOver(false);
    if (picker.current) picker.current.value = "";
    if (busy !== "import" && event.dataTransfer.files[0]) read(event.dataTransfer.files[0], accountId);
  }
  function check(event: FormEvent) {
    event.preventDefault();
    const at = localInstant(downloaded);
    if (!file || busy) return;
    if (!at) { setProblem("Enter the date and time you downloaded the file."); return; }
    setPreview(null);
    void step("preview", async () => {
      const result = await send<Preview>(`accounts/${accountId}/export-files/preview?downloadedAt=${encodeURIComponent(at)}`, new Blob([file]));
      return () => setPreview(result);
    });
  }
  function commit() {
    if (!preview || busy) return;
    const { importId, summary } = preview;
    void step("import", async () => {
      const result = await send<{ newPosts: number; readings: number }>(`export-files/${importId}/commit`, JSON.stringify({ expectedReadings: summary.readings, expectedPosts: summary.newPosts, acceptSkipped: summary.skippedRows > 0 }));
      return () => {
        setDone({ text: `Imported ${some(result.readings, "reading")} and ${some(result.newPosts, "new post")}.`, accountId });
        setPreview(null); setFound(null); setFile(null);
        if (picker.current) picker.current.value = "";
        router.refresh();
      };
    });
  }

  const summary = preview?.summary;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return <section className="card" id="upload" aria-labelledby="upload-title">
    <h2 id="upload-title">Upload your post list</h2>
    <p className="muted">Download your post list from the platform and drop it here. You see a preview first. Nothing is stored until you import.</p>
    <details className="more"><summary>Which file do I need?</summary>
      <p><strong>X:</strong> in X analytics, open Content, choose a date range that ends today, and download the CSV. Upload it as it is; opening and saving it in a spreadsheet damages the post numbers.</p>
      <p>{SUPPORTED}</p></details>
    <div className={`drop${over ? " is-over" : ""}`} onDragOver={(event) => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
      <div className="fields">
        <label className="field">Account<select className="input" disabled={busy === "import"} value={accountId} onChange={(event) => { setAccountId(event.target.value); read(file, event.target.value); }}>{accounts.map((item) => <option key={item.accountId} value={item.accountId}>{item.label}</option>)}</select></label>
        <label className="field">Downloaded file<input ref={picker} className="input" type="file" disabled={busy === "import"} accept=".csv,.xlsx,text/csv" onClick={(event) => { event.currentTarget.value = ""; }} onChange={(event) => { const chosen = event.currentTarget.files?.[0]; if (chosen) read(chosen, accountId); }} /></label>
      </div>
      <p className="hint">{file ? <>Chosen: <strong>{file.name}</strong></> : "Choose a file, or drop it anywhere in this box."}</p>
    </div>
    <div ref={outcome} tabIndex={-1} role="status" aria-live="polite">
      {busy === "read" && <p>Reading the file…</p>}
      {problem && <p className="form-bad">{problem}</p>}
      {done && <p className="form-good">{done.text} <a href={`/scopes/${scopeId}/posts?accountId=${done.accountId}&range=365`}>See the posts</a></p>}
    </div>
    {found && <div className="stack-tight">
      <h3>What this file is</h3>
      <dl className="facts">
        <div><dt>File</dt><dd>{FORMAT_NAME[found.format] ?? found.format}</dd></div>
        {found.handles.length > 0 && <div><dt>{found.handles.length === 1 ? "Account" : "Accounts"}</dt><dd>{found.handles.slice(0, 5).map((name) => `@${name}`).join(", ")}{found.handles.length > 5 && ` and ${found.handles.length - 5} more`}</dd></div>}
        {found.followers ? <div><dt>Followers on {found.followers.date}</dt><dd className="num">{formatCount(found.followers.value)}</dd></div>
          : <div><dt>Posts</dt><dd>{found.posts === found.total ? formatCount(found.posts) : `${formatCount(found.posts)} usable of ${some(found.total, "row")}`}</dd></div>}
        {found.oldestPostAt && found.newestPostAt && <div><dt>Published</dt><dd>{found.oldestPostAt === found.newestPostAt ? formatUtc(found.newestPostAt) : <>{formatUtc(found.oldestPostAt)} to {formatUtc(found.newestPostAt)}</>}</dd></div>}
      </dl>
      {!found.importable ? <p><strong>Not available yet.</strong> irl can read this file but cannot store its numbers yet. Nothing was imported.</p>
        : <form className="form" onSubmit={check}>
          <label className="field">When did you download this file?<input className="input" type="datetime-local" step={1} required disabled={busy === "import"} value={downloaded} onChange={(event) => { setDownloaded(event.target.value); setPreview(null); }} />
            <span className="hint">In your time zone ({zone}). Filled in from the file&apos;s own date; correct it if you copied or moved the file later. The file does not say when its counts were read, so irl uses this time.</span></label>
          <button type="submit" className="btn" aria-disabled={busy !== ""}>{busy === "preview" ? "Preparing the preview…" : "Confirm the date and preview"}</button>
        </form>}
    </div>}
    {preview && summary && <div className="stack-tight">
      <h3 ref={review} tabIndex={-1}>Preview for {account?.label}</h3>
      <dl className="facts">
        <div><dt>New posts</dt><dd className="num">{formatCount(summary.newPosts)}</dd></div>
        <div><dt>New readings</dt><dd className="num">{formatCount(summary.readings)}</dd></div>
        <div><dt>Already stored</dt><dd className="num">{formatCount(summary.alreadyStored)}</dd></div>
        <div><dt>Left out</dt><dd className="num">{formatCount(summary.skippedRows)}</dd></div>
        <div><dt>Reading time</dt><dd>{formatUtc(summary.readAt)}</dd></div>
      </dl>
      {summary.skipped.length > 0 && <><h4>Left out</h4><ul>{summary.skipped.map((group) => <li key={group.reason}>{skipText(group, preview.trackingSince)}.
        {group.reason === "DIFFERENT_VALUE" ? <ul>{group.rows.map((row) => <li key={row.row}>Row {row.row}{row.column && row.stored !== undefined ? `: ${row.column} is ${formatCount(row.stored)} in irl and ${formatCount(row.file ?? "")} in the file` : ": the stored reading has other gaps"}</li>)}{group.count > group.rows.length && <li>And {formatCount(group.count - group.rows.length)} more</li>}</ul>
          : group.reason !== "BEFORE_TRACKING" && <> <span className="muted">Row {group.rows.slice(0, 12).map((row) => row.column ? `${row.row} (${row.column})` : row.row).join(", ")}{group.count > 12 && ` and ${formatCount(group.count - 12)} more`}</span></>}</li>)}</ul></>}
      {preview.sample.length > 0 && <div className="table-wrap" tabIndex={0} role="region" aria-label="First readings to import"><table className="table"><thead><tr><th scope="col">Post</th><th scope="col">Published</th>{COUNTS.map((name) => <th key={name} scope="col" className="right">{COUNT_NAME[name]}</th>)}</tr></thead>
        <tbody>{preview.sample.slice(0, ROWS).map((row) => <tr key={row.row}><td>{row.name}{!row.isNew && <span className="reason">already in irl</span>}</td><td>{formatUtc(row.publishedAt)}</td>{COUNTS.map((name) => <td key={name} className="right num">{row.counts[name] == null ? <span className="muted">missing</span> : formatCount(row.counts[name])}</td>)}</tr>)}</tbody></table></div>}
      {summary.readings > ROWS && <p className="muted">Showing {ROWS} of {formatCount(summary.readings)}. All of them are imported.</p>}
      {summary.withMissingValues > 0 && <p className="muted">{some(summary.withMissingValues, "reading has", "readings have")} a blank count. It is stored as missing, not as 0.</p>}
      {found?.platform === "x" && <><h4>Good to know</h4><ul>
        <li>X does not say whether these counts stop at the end of the date range or at the download. If your range ended earlier, the counts may be older than the reading time.</li>
        <li>The file mixes posts and replies and does not mark them. {found.startingWithMention > 0 && `${some(found.startingWithMention, "text begins", "texts begin")} with @, so some of these are probably replies. `}irl stores all of them without a type.</li>
        <li>Bookmarks, shares, follows, profile visits and clicks are in the file but are not stored yet.</li>
        <li>Imported numbers are marked as self-reported. They do not verify the account.</li>
        {found.ignoredColumns.length > 0 && <li>Columns irl does not know: {found.ignoredColumns.join(", ")}.</li>}</ul></>}
      {summary.readings > 0 ? <div><button type="button" className="btn btn-primary" onClick={commit} aria-disabled={busy !== ""}>{busy === "import" ? "Importing…" : `Import ${some(summary.readings, "reading")}${summary.skippedRows > 0 ? ` and leave out ${some(summary.skippedRows, "row")}` : ""}`}</button></div>
        : <p><strong>There is nothing new to import.</strong></p>}
    </div>}
    <details className="more sub"><summary>Other CSV</summary><p className="muted">For numbers from another source, in irl&apos;s own columns. <a href={TEMPLATE} download="irl-readings-template.csv">Download the template</a>.</p><ImportPanel scopeId={scopeId} accounts={accounts} /></details>
  </section>;
}
