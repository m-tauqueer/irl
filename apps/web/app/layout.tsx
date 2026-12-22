import type { Metadata, Viewport } from "next";
import { load, type ScopeSummary } from "../lib/api";
import { NamedScopeOnly } from "./named-scope";
import { Shell } from "./shell";
import "./ui.css";
import "./shell.css";
import "./charts.css";

export const metadata: Metadata = { title: { default: "irl", template: "%s · irl" }, description: "Self-hosted creator analytics" };
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: [{ media: "(prefers-color-scheme: light)", color: "#f3f3f1" }, { media: "(prefers-color-scheme: dark)", color: "#0a0a0b" }] };
// Runs before the first paint: the saved theme and sidebar state never flash. The cookie says that scripts run here, so
// the next page may show a loading picture that a script replaces (scopes/[scopeId]/layout.tsx).
const boot = `(function(){document.cookie="irl_js=1;path=/;samesite=lax";try{var d=document.documentElement,t=localStorage.getItem("irl-theme");d.classList.toggle("dark",t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches));d.classList.toggle("side-collapsed",localStorage.getItem("irl-side")==="collapsed");}catch(e){}})();`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const scopes = await load<ScopeSummary[]>("/scopes");
  return <html lang="en" suppressHydrationWarning>
    <head><script dangerouslySetInnerHTML={{ __html: boot }} /></head>
    <body>{scopes.ok && scopes.data.length > 0 ? <Shell scopes={scopes.data}>{children}</Shell> : <main className="plain stack">{scopes.ok || scopes.code === "UNAUTHENTICATED" ? children : <NamedScopeOnly>{children}</NamedScopeOnly>}</main>}<div id="announce" className="sr-only" role="status" aria-live="polite" /></body>
  </html>;
}
