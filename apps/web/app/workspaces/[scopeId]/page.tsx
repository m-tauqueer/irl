import { redirect } from "next/navigation";
/** Earlier links to workspace settings keep working; every scope now has one settings address. */
export default async function WorkspaceRedirect({ params }: { params: Promise<{ scopeId: string }> }) {
  const { scopeId } = await params;
  redirect(`/scopes/${encodeURIComponent(scopeId)}/settings`);
}
