import { apiFetch, type ScopeDetail } from "../../../lib/api";
import { ActionForm } from "../../action-form";
interface WorkspaceSettings extends ScopeDetail {
  members: Array<{ userId: string; email: string; role: "OWNER" | "ADMIN" | "MEMBER" }>;
  invites: Array<{ inviteId: string; email: string; role: string; expiresAt: string }>;
}
export default async function WorkspaceSettingsPage({ params }: { params: Promise<{ scopeId: string }> }) {
  const { scopeId } = await params;
  const response = await apiFetch(`/workspaces/${encodeURIComponent(scopeId)}`);
  if (!response.ok) return <main><h1>Workspace unavailable</h1><a href="/scopes">Choose a scope</a></main>;
  const workspace = await response.json() as WorkspaceSettings;
  const canInvite = workspace.role === "OWNER" || workspace.role === "ADMIN";
  const isLastOwner = workspace.role === "OWNER" && workspace.members.filter((member) => member.role === "OWNER").length === 1;
  return <main><h1>{workspace.name}: members and settings</h1><p>Your role: {workspace.role}</p>
    <h2>Members</h2><ul>{workspace.members.map((member) => <li key={member.userId}>{member.email} ({member.role})
      {member.role !== "OWNER" && (workspace.role === "OWNER" || (workspace.role === "ADMIN" && member.role === "MEMBER")) && <ActionForm endpoint={`/api/v1/workspaces/${scopeId}/members/${member.userId}/remove`} label="Remove member" />}
      {workspace.role === "OWNER" && member.userId !== workspace.userId && <ActionForm endpoint={`/api/v1/workspaces/${scopeId}/transfer`} label="Transfer ownership"><input name="userId" type="hidden" value={member.userId} /></ActionForm>}
    </li>)}</ul>
    {canInvite && <><h2>Invite a colleague</h2><ActionForm endpoint={`/api/v1/workspaces/${scopeId}/invites`} label="Create invitation">
      <label>Company email<input name="email" type="email" required /></label>
      <label>Role<select name="role" defaultValue="MEMBER"><option value="MEMBER">Member</option>{workspace.role === "OWNER" && <option value="ADMIN">Admin</option>}</select></label>
    </ActionForm><h2>Pending invitations</h2><ul>{workspace.invites.map((invite) => <li key={invite.inviteId}>{invite.email} ({invite.role})<ActionForm endpoint={`/api/v1/workspaces/${scopeId}/invites/${invite.inviteId}/revoke`} label="Revoke invitation" /></li>)}</ul></>}
    {isLastOwner ? <p>Transfer ownership before leaving this workspace.</p> : <ActionForm endpoint={`/api/v1/workspaces/${scopeId}/leave`} label="Leave workspace" redirectTo="/scopes" />}
  </main>;
}
