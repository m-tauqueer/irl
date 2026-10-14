"use client";
import { useState, type ReactNode, type FormEvent } from "react";
import { useRouter } from "next/navigation";

const MESSAGES: Record<string, string> = {
  UNAUTHENTICATED: "Please sign in again.", FORBIDDEN_SCOPE: "This workspace is not available to you.",
  INSUFFICIENT_ROLE: "Your role does not allow this action.", INVITE_INVALID: "This invitation has expired or is no longer available.",
  CONFLICT: "Transfer ownership before the last owner leaves.", VALIDATION_ERROR: "Check the values and try again.",
  CAPABILITY_UNAVAILABLE: "AI reports are off until an operator selects one provider. Measured analytics stay available.",
  BUDGET_EXHAUSTED: "The report allowance is used up.",
  SERVICE_UNAVAILABLE: "The installation is not ready for that action yet. Wait for the service to finish starting, then try again.",
  NOT_FOUND: "That record is not in this scope.",
};
export function ActionForm({ endpoint, label, children, redirectTo }: { endpoint: string; label: string; children?: ReactNode; redirectTo?: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [inviteUrl, setInviteUrl] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    setPending(true); setMessage(""); setInviteUrl("");
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const result = response.status === 204 ? {} : await response.json() as { code?: string; inviteUrl?: string; scopeId?: string; postId?: string };
      if (!response.ok) { setMessage(MESSAGES[result.code ?? ""] ?? "The action could not be completed. Try again."); return; }
      if (result.inviteUrl) setInviteUrl(result.inviteUrl);
      else if (redirectTo) router.push(redirectTo);
      else if (result.postId && result.scopeId) router.push(`/scopes/${result.scopeId}/posts/${result.postId}`);
      else if (result.scopeId) router.push(`/scopes/${result.scopeId}`);
      else setMessage("Saved.");
      router.refresh();
    } catch { setMessage("The service is unavailable. Try again."); }
    finally { setPending(false); }
  }
  return <form onSubmit={submit}>
    {children}
    <button type="submit" disabled={pending}>{pending ? "Working…" : label}</button>
    {message && <p role="status">{message}</p>}
    {inviteUrl && <label>Share this invitation link<input aria-label="Invitation link" value={inviteUrl} readOnly onFocus={(event) => event.currentTarget.select()} /></label>}
  </form>;
}
