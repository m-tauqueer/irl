import { canManage, load, type ScopeDetail } from "../../../../lib/api";
import { ROLE_LABEL } from "../../../../lib/format";
import { ActionForm } from "../../../action-form";
import { Badge, Card, PageHead, Time } from "../../../ui";
import { EraseForm } from "./erase-form";
import { Unavailable } from "../../../unavailable";

export const metadata = { title: "Settings" };
interface WorkspaceSettings extends ScopeDetail {
  members: Array<{ userId: string; email: string; role: "OWNER" | "ADMIN" | "MEMBER" }>;
  invites: Array<{ inviteId: string; email: string; role: string; expiresAt: string }>;
}
const LAST_OWNER = { CONFLICT: "A workspace needs an owner. Transfer ownership first." };

function ExportCard({ base, manages }: { base: string; manages: boolean }) {
  return <Card title="Export"><p><strong>Everything</strong> is one JSON file: members with their email addresses, accounts, posts, every reading, reports, imports, collection runs and usage{manages ? ", with invitations and activity" : ". Former members, invitations and activity are for owners and admins"}. Saved logins and keys are never included, and nothing comes from another workspace.</p>
    <p><strong>Spreadsheets</strong> are CSV files: one row for each post with its latest exact counts, or one row for each reading. A count that was never read is an empty cell, not 0.</p>
    <div className="row"><a className="btn" href={`/api/v1/scopes/${base}/export`} download>Download export</a><a className="btn" href={`/api/v1/scopes/${base}/export/posts.csv`} download>Posts (CSV)</a><a className="btn" href={`/api/v1/scopes/${base}/export/readings.csv`} download>Readings (CSV)</a></div></Card>;
}

export default async function SettingsPage({ params }: { params: Promise<{ scopeId: string }> }) {
  const { scopeId } = await params;
  const base = encodeURIComponent(scopeId);
  const scope = await load<ScopeDetail>(`/scopes/${base}`);
  if (!scope.ok) return <Unavailable code={scope.code} title="Settings" />;
  if (scope.data.kind === "PERSONAL") return <div className="stack">
    <PageHead title="Settings">Personal</PageHead>
    <Card title="Who can see this"><p>Only you. Joining a workspace does not share your Personal accounts, posts or reports, and workspace admins cannot open them.</p></Card>
    <Card title="Accounts"><p>Connections and manual entry are on the <a href={`/scopes/${base}/accounts`}>Accounts</a> page.</p></Card>
    <ExportCard base={base} manages />
    <Card title="Erase my Personal data"><p>Erases every account, post, reading and report in Personal. Other workspaces are not touched. You see what goes before you decide.</p><EraseForm base={base} label="Erase Personal data" /></Card>
  </div>;
  const loaded = await load<WorkspaceSettings>(`/workspaces/${base}`);
  if (!loaded.ok) return <Unavailable code={loaded.code} title="Settings" />;
  const workspace = loaded.data;
  const manages = canManage(workspace.role);
  const lastOwner = workspace.role === "OWNER" && workspace.members.filter((member) => member.role === "OWNER").length === 1;
  return <div className="stack">
    <PageHead title="Settings" actions={<Badge icon="user">Your role: {ROLE_LABEL[workspace.role]}</Badge>}>{workspace.name}</PageHead>
    <Card title="Members">
      <ul className="people">{workspace.members.map((member) => {
        const removable = member.role !== "OWNER" && member.userId !== workspace.userId && (workspace.role === "OWNER" || (workspace.role === "ADMIN" && member.role === "MEMBER"));
        return <li key={member.userId}><div><span><strong>{member.email}</strong>{member.userId === workspace.userId && " (you)"}</span><span className="muted small">{ROLE_LABEL[member.role]}</span></div>
          <div className="row">
            {removable && <ActionForm endpoint={`/api/v1/workspaces/${base}/members/${member.userId}/remove`} label="Remove member" variant="default" done="Removed." subject={member.email} confirm={`${member.email} loses access to this workspace at once. Shared data stays.`} />}
            {workspace.role === "OWNER" && member.userId !== workspace.userId && <ActionForm endpoint={`/api/v1/workspaces/${base}/transfer`} label="Transfer ownership" variant="quiet" done="Ownership transferred." subject={member.email} confirm={`${member.email} becomes the owner and you become an admin. Admin invitations you sent are revoked. Only the new owner can undo this.`}><input name="userId" type="hidden" value={member.userId} /></ActionForm>}
          </div></li>;
      })}</ul>
    </Card>
    {manages ? <div className="grid-2">
      <Card title="Invite a colleague"><ActionForm endpoint={`/api/v1/workspaces/${base}/invites`} label="Create invitation" messages={{ VALIDATION_ERROR: "Use an email address on an approved company domain." }}>
        <div className="fields"><label className="field">Company email<input className="input" name="email" type="email" required autoComplete="off" /></label>
          <label className="field">Role<select className="input" name="role" defaultValue="MEMBER"><option value="MEMBER">Member</option>{workspace.role === "OWNER" && <option value="ADMIN">Admin</option>}</select></label></div>
      </ActionForm></Card>
      <Card title="Pending invitations">{workspace.invites.length === 0 ? <p className="muted">None.</p> : <ul className="people">{workspace.invites.map((invite) => <li key={invite.inviteId}><div><strong>{invite.email}</strong><span className="muted small">{ROLE_LABEL[invite.role]}, ends <Time at={invite.expiresAt} /></span></div>
        <ActionForm endpoint={`/api/v1/workspaces/${base}/invites/${invite.inviteId}/revoke`} label="Revoke invitation" variant="default" done="Revoked." subject={invite.email} /></li>)}</ul>}</Card>
    </div> : <Card title="Invitations"><p className="muted">Owners and admins invite people and manage connections.</p></Card>}
    <ExportCard base={base} manages={manages} />
    <Card title="Leave this workspace">{lastOwner ? <p>You are the only owner. Transfer ownership before you leave.</p> : <ActionForm endpoint={`/api/v1/workspaces/${base}/leave`} label="Leave workspace" variant="danger" redirectTo="/scopes" messages={LAST_OWNER} confirm="You lose access at once. Accounts and history stay with the workspace." />}</Card>
    {workspace.role === "OWNER" && <Card title="Erase this workspace"><p>Erases the workspace and everything in it, for every member. To keep it and only leave, transfer ownership instead.</p><EraseForm base={base} label="Erase workspace" /></Card>}
  </div>;
}
