import { apiFetch, type ScopeSummary } from "../lib/api";
import { ActionForm } from "./action-form";
export const metadata = { title: "irl", description: "Self-hosted creator analytics" };
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  let scopes: ScopeSummary[] = [];
  try { const response = await apiFetch("/scopes"); if (response.ok) scopes = await response.json() as ScopeSummary[]; } catch { /* Login stays available while the API starts. */ }
  return <html lang="en"><body><nav aria-label="Scope navigation"><a href="/">irl</a> | <a href="/scopes">Scopes</a>
    {scopes.map((scope) => <span key={scope.scopeId}> | <a href={`/scopes/${scope.scopeId}`}>{scope.name}</a></span>)}
    {scopes.length > 0 && <ActionForm endpoint="/api/v1/auth/logout" label="Sign out" redirectTo="/login" />}
  </nav>{children}</body></html>;
}
