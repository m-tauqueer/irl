import { load } from "../../../lib/api";
import { ROLE_LABEL, formatUtc } from "../../../lib/format";
import { ActionForm } from "../../action-form";
import { Card, Empty } from "../../ui";

export const metadata = { title: "Invitation" };
export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invite = await load<{ workspaceName: string; role: string; expiresAt: string }>(`/invites/${encodeURIComponent(token)}`, false);
  if (!invite.ok) return <><h1>Invitation unavailable</h1><Empty title={invite.code !== "INVITE_INVALID" ? "The service did not answer" : "This link cannot be used"}>{invite.code !== "INVITE_INVALID" ? "Wait a moment, then reload." : "It has expired or is no longer available. Ask for a new invitation."}</Empty></>;
  const session = await load("/me");
  return <Card><h1>Join {invite.data.workspaceName}</h1><p>Your role will be {ROLE_LABEL[invite.data.role] ?? invite.data.role}. The invitation ends {formatUtc(invite.data.expiresAt)}. Your Personal scope stays private.</p>
    {session.ok ? <ActionForm endpoint={`/api/v1/invites/${encodeURIComponent(token)}/accept`} label="Join workspace" messages={{ FORBIDDEN_SCOPE: "This invitation is for another company account. Sign out, then sign in with the invited one.", INVITE_INVALID: "This invitation has ended, or it is for another company account." }} /> : <><p>Sign in with the company account that was invited.</p><p><a className="btn btn-primary" href={`/login?returnTo=${encodeURIComponent(`/invites/${token}`)}`}>Sign in</a></p></>}
  </Card>;
}
