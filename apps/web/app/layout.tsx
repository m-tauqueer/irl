import Script from "next/script";
import { apiFetch, type ScopeSummary } from "../lib/api";
import { Shell } from "./shell";
import "./shell.css";
export const metadata = { title: "irl", description: "Self-hosted creator analytics" };
const themeBoot = `(function(){try{var t=localStorage.getItem("irl-theme");var dark=t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",dark);}catch(e){}})();`;
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  let scopes: ScopeSummary[] = [];
  try { const response = await apiFetch("/scopes"); if (response.ok) scopes = await response.json() as ScopeSummary[]; } catch { /* Login stays available while the API starts. */ }
  return <html lang="en" suppressHydrationWarning><body><Script id="irl-theme" strategy="beforeInteractive">{themeBoot}</Script>{scopes.length > 0 ? <Shell scopes={scopes}>{children}</Shell> : <div className="plain">{children}</div>}</body></html>;
}
