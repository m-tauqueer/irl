"use client";
import { useId, useLayoutEffect, useRef, useState, type ReactNode, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { refusalText, type Refusal } from "../lib/entry";
import { errorMessage } from "../lib/messages";

type Result = Refusal & { inviteUrl?: string; scopeId?: string; postId?: string; status?: string };

/**
 * One POST. The endpoint names its scope, so a late answer can only describe that scope; once the reader starts to
 * leave the page, a late answer no longer navigates. `confirm` asks a second question before anything is sent.
 */
export function ActionForm({ endpoint, label, children, redirectTo, confirm, messages, done = "Saved.", variant = "primary", resetOnDone = false, subject, platform, correctHref, insist }: {
  endpoint: string; label: string; children?: ReactNode; redirectTo?: string; confirm?: string; messages?: Record<string, string>; done?: string | Record<string, string>;
  variant?: "primary" | "default" | "danger" | "quiet"; resetOnDone?: boolean;
  /** Whom or what the action concerns, when a page repeats the same button. */
  subject?: string;
  /** Names a refused count the way this platform does. */
  platform?: string;
  /** Where a reading that is already there can be corrected; its id is added at the end. */
  correctHref?: string;
  /** Refusals the person may overrule: the question asked, and the field sent with the second try. */
  insist?: Record<string, { question: string; field: string }>;
}) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const why = useId();
  // When the question closes, the button that asked it takes the focus back in the same paint.
  const asked = useRef(false);
  useLayoutEffect(() => {
    if (!asking && asked.current) trigger.current?.focus();
    asked.current = asking;
  }, [asking]);
  useLayoutEffect(() => {
    const element = form.current;
    // A refresh can remove this form while it holds the focus; the page keeps it instead of dropping it to the top.
    return () => { if (element?.contains(document.activeElement)) requestAnimationFrame(() => document.getElementById("content")?.focus()); };
  }, []);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ tone: "good" | "bad"; text: string; correct?: string } | null>(null);
  const [overrule, setOverrule] = useState<{ question: string; field: string } | null>(null);
  const [inviteUrl, setInviteUrl] = useState("");

  function say(tone: "good" | "bad", text: string, correct?: string) {
    setMessage({ tone, text, ...(correct ? { correct } : {}) });
    // The region is in the layout, so the words are still announced when a refresh removes this form.
    const region = document.getElementById("announce");
    if (region) region.textContent = text;
  }
  async function send() {
    const body = { ...Object.fromEntries(new FormData(form.current!)), ...(overrule ? { [overrule.field]: "true" } : {}) };
    let leaving = false;
    const leave = () => { leaving = true; };
    window.addEventListener("beforeunload", leave);
    setPending(true); setMessage(null); setInviteUrl("");
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const result = response.status === 204 ? {} : await response.json() as Result;
      if (leaving) return;
      const question = result.reason ? insist?.[result.reason] : undefined;
      if (question && !overrule) { say("bad", refusalText(result, platform) ?? question.question); setOverrule(question); return; }
      if (!response.ok && result.reason) {
        const text = refusalText(result, platform);
        if (text) { say("bad", text, result.reason === "READING_EXISTS" && correctHref && result.reading ? `${correctHref}${result.reading.snapshotId}` : undefined); return; }
      }
      if (!response.ok) { say("bad", messages?.[result.code ?? ""] ?? errorMessage(result.code)); if (result.code === "FORBIDDEN_SCOPE" && !messages?.FORBIDDEN_SCOPE) router.refresh(); return; }
      if (redirectTo) { window.location.assign(redirectTo); return; }
      if (result.postId && result.scopeId) { window.location.assign(`/scopes/${result.scopeId}/posts/${result.postId}`); return; }
      if (result.scopeId) { window.location.assign(`/scopes/${result.scopeId}/overview`); return; }
      if (result.inviteUrl) setInviteUrl(result.inviteUrl);
      else say("good", typeof done === "string" ? done : done[result.status ?? ""] ?? "Saved.");
      // An answer with a status is an accepted request; pressing again asks anew instead of repeating it.
      if (result.status) form.current?.dispatchEvent(new Event("accepted"));
      if (resetOnDone) form.current?.reset();
      router.refresh();
    } catch { if (!leaving) say("bad", errorMessage("SERVICE_UNAVAILABLE")); }
    finally { window.removeEventListener("beforeunload", leave); setPending(false); setAsking(false); if (overrule) setOverrule(null); }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (confirm && !asking) { setMessage(null); setAsking(true); return; }
    void send();
  }
  const look = variant === "default" ? "" : `btn-${variant}`;
  return <form ref={form} className="form" onSubmit={submit} onInput={overrule ? () => { setOverrule(null); setMessage(null); } : undefined}>
    {children}
    {overrule ? <div className="stack-tight" role="group" aria-label="Confirm">
      <p id={why}>{message?.text} {overrule.question}</p>
      <div className="row"><button type="submit" className="btn" aria-disabled={pending} aria-describedby={why} autoFocus>{pending ? "Working…" : `${label} anyway`}</button>
        <button type="button" className="btn" disabled={pending} onClick={() => { setOverrule(null); setMessage(null); }}>Cancel</button></div>
    </div> : asking && confirm ? <div className="stack-tight" role="group" aria-label="Confirm">
      <p id={why}>{confirm}</p>
      <div className="row"><button type="submit" className="btn btn-danger" aria-disabled={pending} aria-describedby={why} autoFocus>{pending ? "Working…" : `Yes, ${label.toLowerCase()}`}</button>
        <button type="button" className="btn" disabled={pending} onClick={() => setAsking(false)}>Cancel</button></div>
    </div> : <button ref={trigger} type="submit" className={`btn ${look}`} aria-disabled={pending} aria-label={subject && !pending ? `${label}: ${subject}` : undefined}>{pending ? "Working…" : label}</button>}
    {message && !overrule && <p className={message.tone === "bad" ? "form-bad" : "form-good"}>{message.text}{message.correct && <> <a href={message.correct}>Correct that reading</a></>}</p>}
    {inviteUrl && <label className="field">Share this invitation link<input className="input" aria-label="Invitation link" value={inviteUrl} readOnly onFocus={(event) => event.currentTarget.select()} /></label>}
  </form>;
}
