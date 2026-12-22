"use client";
import { useEffect, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { ROLE_LABEL, scopeName } from "../lib/format";
import type { ScopeSummary } from "../lib/api";
import { ActionForm } from "./action-form";
import { Icon, Mark, type IconName } from "./icons";
import { Menu } from "./menu";
import { ThemeToggle } from "./theme";

const PRIMARY: ReadonlyArray<readonly [IconName, string, string]> = [
  ["overview", "Overview", "Overview"],
  ["posts", "Posts", "Posts"],
  ["audience", "Audience", "Audience"],
  ["analyst", "AI Analyst", "Analyst"],
  ["accounts", "Accounts", "Accounts"],
];
const SECTIONS = new Set<string>([...PRIMARY.map(([key]) => key), "settings"]);

/** The scope and section come from the address alone, so a tab, a refresh and Back always name the same scope. */
export function placeFromPath(path: string): { scopeId: string | undefined; section: string } {
  const match = path.match(/^\/scopes\/([^/]+)(?:\/([^/]+))?/);
  // Update counts is reached from Accounts and has no place of its own in the menu.
  const section = match?.[2] === "update" ? "accounts" : match?.[2] ?? "overview";
  return { scopeId: match?.[1], section: SECTIONS.has(section) ? section : "overview" };
}

function kindOf(scope: ScopeSummary): string {
  return scope.kind === "PERSONAL" ? "Personal, private to you" : `Workspace, ${ROLE_LABEL[scope.role]?.toLowerCase() ?? scope.role}`;
}

// Navigation uses ordinary links. Each page load asks the API again for the scope list and the page, so nothing from
// another scope or an earlier membership is kept in a client cache.
export function Shell({ scopes, children }: { scopes: ScopeSummary[]; children: ReactNode }) {
  const path = usePathname();
  const { scopeId, section } = placeFromPath(path);
  const scope = scopes.find((item) => item.scopeId === scopeId);
  useEffect(() => {
    // The browser may keep a left page in memory and restore it on Back. That copy was authorized in the past, so it is
    // hidden as it is stored and asked for again when it returns.
    const stored = (event: PageTransitionEvent) => { if (event.persisted) document.documentElement.dataset.stored = "true"; };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
    window.addEventListener("pagehide", stored);
    window.addEventListener("pageshow", restored);
    return () => { window.removeEventListener("pagehide", stored); window.removeEventListener("pageshow", restored); };
  }, []);
  function toggleSide() {
    const collapsed = document.documentElement.classList.toggle("side-collapsed");
    try { localStorage.setItem("irl-side", collapsed ? "collapsed" : "open"); } catch { /* Not remembered. */ }
  }
  const settings = scope ? `/scopes/${scope.scopeId}/settings` : "/scopes";
  return <div className="shell">
    <a className="btn skip" href="#content">Skip to content</a>
    <div className="side-slot">
      <aside className="side" aria-label="Sidebar">
        <div className="side-head">
          <a className="brand" href="/scopes" aria-label="irl, all workspaces"><Mark />irl</a>
          <button type="button" className="btn btn-icon btn-quiet" aria-label="Show or hide menu labels" title="Show or hide menu labels" onClick={toggleSide}><Icon name="menu" /></button>
        </div>
        <nav className="nav" aria-label="Main">
          {scope ? <ul>{PRIMARY.map(([key, label]) => <li key={key}><a href={`/scopes/${scope.scopeId}/${key}`} aria-current={section === key ? "page" : undefined} title={label}><Icon name={key} /><span>{label}</span></a></li>)}</ul> : <span />}
          <ul><li><a href={settings} aria-current={scope && section === "settings" ? "page" : undefined} title={scope ? "Settings" : "All workspaces"}><Icon name="settings" /><span>{scope ? "Settings" : "All workspaces"}</span></a></li></ul>
        </nav>
      </aside>
    </div>
    <div className="main-col">
      <header className="topbar">
        <Menu className="scope" buttonClass="scope-btn"
          trigger={<><span className="sr-only">Workspace: </span><span className="scope-text"><span className="scope-name">{scope ? scopeName(scope, scopes) : "Choose a workspace"}</span>{scope && <span className="scope-kind">{kindOf(scope)}</span>}</span><Icon name="chevron" /></>}>
          {(["PERSONAL", "WORKSPACE"] as const).map((kind) => {
            const group = scopes.filter((item) => item.kind === kind);
            return group.length > 0 && <div key={kind}><p className="menu-title" aria-hidden="true">{kind === "PERSONAL" ? "Personal" : "Workspaces"}</p>
              <ul aria-label={kind === "PERSONAL" ? "Personal" : "Workspaces"}>{group.map((item) => <li key={item.scopeId}><a href={`/scopes/${item.scopeId}/${section}`} aria-current={item.scopeId === scope?.scopeId ? "true" : undefined}>
                <span>{scopeName(item, scopes)}<span className="muted small"> {ROLE_LABEL[item.role]}</span></span>{item.scopeId === scope?.scopeId && <Icon name="check" />}</a></li>)}</ul></div>;
          })}
          <div className="menu-foot"><a href="/scopes">See all or create a workspace</a></div>
        </Menu>
        <span className="spacer" />
        <ThemeToggle />
        <Menu buttonClass="btn-icon" align="right" label="Account menu" trigger={<Icon name="user" />}>
          <ul>
            {scope && <li><a href={settings}>Settings for {scopeName(scope, scopes)}</a></li>}
            <li><a href="/scopes">All workspaces</a></li>
          </ul>
          <div className="menu-foot"><ActionForm endpoint="/api/v1/auth/logout" label="Sign out" redirectTo="/login" variant="quiet" /></div>
        </Menu>
      </header>
      {/* The heading order and focus target are the same on every page. */}
      <main className="canvas" id="content" tabIndex={-1}>{children}</main>
    </div>
    {scope && <nav className="tabbar" aria-label="Main, compact"><ul>{PRIMARY.map(([key, label, short]) => <li key={key}><a href={`/scopes/${scope.scopeId}/${key}`} aria-label={label} aria-current={section === key ? "page" : undefined}><Icon name={key} />{short}</a></li>)}</ul></nav>}
  </div>;
}
