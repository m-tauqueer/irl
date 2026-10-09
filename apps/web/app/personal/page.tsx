import { apiFetch } from "../../lib/api";
export default async function PersonalPage() {
  const response = await apiFetch("/me");
  if (!response.ok) return <main><h1>Personal</h1><p>Sign in to see your personal scope.</p><a href="/login">Sign in</a></main>;
  const profile = await response.json() as { email: string; personalScopeId: string };
  return <main><h1>Personal</h1><p>{profile.email}</p><a href={`/scopes/${profile.personalScopeId}`}>Open Personal</a></main>;
}
