import { redirect } from "next/navigation";

export default async function ScopePage({ params }: { params: Promise<{ scopeId: string }> }) {
  const { scopeId } = await params;
  redirect(`/scopes/${scopeId}/overview`);
}
