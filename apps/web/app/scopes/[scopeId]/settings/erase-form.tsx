"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage } from "../../../../lib/messages";
import { counted } from "../../../../lib/format";

interface Preview { confirmation: string; expiresAt: string; kind: "PERSONAL" | "WORKSPACE"; phrase: string; removes: { accounts: number; posts: number; readings: number; reports: number; members: number }; signIn: "REMOVED" | "KEPT" | null }

/** Two steps: the server says what would go and opens a ten-minute confirmation; then the name is typed. */
export function EraseForm({ base, label }: { base: string; label: string }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState("");
  const [phrase, setPhrase] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (preview) heading.current?.focus(); else if (asked.current) trigger.current?.focus();
    asked.current = preview !== null;
  }, [preview]);

  async function post(path: string, body: unknown): Promise<Record<string, unknown> | null> {
    setPending(true); setProblem("");
    try {
      const response = await fetch(`/api/v1/scopes/${base}/erasure${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json() as Record<string, unknown> & { code?: string };
      if (response.ok) return result;
      fail(result.code === "VALIDATION_ERROR" ? "That does not match. Nothing was erased." : result.code === "CONFLICT" ? "This confirmation has expired. Nothing was erased. Cancel and start again." : errorMessage(result.code));
    } catch { fail("The answer did not arrive. Reload the page to see whether it still exists."); }
    finally { setPending(false); }
    return null;
  }
  function fail(text: string) {
    setProblem(text);
    const region = document.getElementById("announce");
    if (region) region.textContent = text;
  }
  async function ask() { const result = await post("", {}); if (result) { setPhrase(""); setPreview(result as unknown as Preview); } }
  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (pending || !preview) return;
    const result = await post("/confirm", { confirmation: preview.confirmation, phrase });
    if (result) window.location.assign(`/erased${result.signIn ? `?signIn=${String(result.signIn)}` : ""}`);
  }

  const bad = problem && <p className="form-bad">{problem}</p>;
  if (!preview) return <div className="form"><button ref={trigger} type="button" className="btn btn-danger" aria-disabled={pending} onClick={() => { if (!pending) void ask(); }}>{pending ? "Working…" : label}</button>{bad}</div>;
  const { removes } = preview;
  return <form className="form" onSubmit={confirm}>
    <h3 ref={heading} tabIndex={-1}>This cannot be undone</h3>
    <ul>
      <li>{[counted(removes.accounts, "account"), counted(removes.posts, "post"), counted(removes.readings, "reading"), counted(removes.reports, "report")].join(", ")} will be erased.</li>
      {preview.kind === "WORKSPACE" && <li>{counted(removes.members, "member")} will lose access at once.</li>}
      {preview.signIn === "REMOVED" && <li>Your email address and Google id go too, because you are in no workspace. You will be signed out.</li>}
      {preview.signIn === "KEPT" && <li>Your sign-in stays, because a workspace or a personal limit needs it. To remove it too, leave every workspace first.</li>}
      <li>Saved connections are deleted here. The platform is not told: also remove irl under connected apps there.</li>
      <li>Usage totals stay without any content, so limits still hold.</li>
      <li>Backups made earlier keep the data until the operator deletes them.</li>
    </ul>
    <label className="field">Type {preview.phrase} to confirm<input className="input" value={phrase} onChange={(event) => setPhrase(event.target.value)} autoComplete="off" spellCheck={false} required /></label>
    <div className="row"><button type="submit" className="btn btn-danger" aria-disabled={pending}>{pending ? "Working…" : "Erase for good"}</button>
      <button type="button" className="btn" disabled={pending} onClick={() => { setPreview(null); setProblem(""); }}>Cancel</button></div>
    {bad}
  </form>;
}
