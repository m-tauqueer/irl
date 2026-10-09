import { apiFetch } from "../../../lib/api";
import { ActionForm } from "../../action-form";
export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const preview = await apiFetch(`/invites/${encodeURIComponent(token)}`, false);
  if (!preview.ok) return <main><h1>Invitation unavailable</h1><p>The link has expired or is no longer available.</p></main>;
  const invite = await preview.json() as { workspaceName: string; role: string; expiresAt: string };
  const session = await apiFetch("/me");
  return <main><h1>Join {invite.workspaceName}</h1><p>Invited role: {invite.role}</p>
    {session.ok ? <ActionForm endpoint={`/api/v1/invites/${encodeURIComponent(token)}/accept`} label="Join workspace" /> : <><p>Sign in with your invited company account.</p><a href={`/login?returnTo=${encodeURIComponent(`/invites/${token}`)}`}>Sign in</a></>}
  </main>;
}
