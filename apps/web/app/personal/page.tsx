import { redirect } from "next/navigation";
import { load } from "../../lib/api";
import { Unavailable } from "../unavailable";
export const metadata = { title: "Personal" };
export default async function PersonalPage() {
  const profile = await load<{ personalScopeId: string }>("/me");
  if (!profile.ok) return <Unavailable code={profile.code} title="Personal" />;
  redirect(`/scopes/${profile.data.personalScopeId}/overview`);
}
