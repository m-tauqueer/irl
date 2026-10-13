"use client";
import { useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ActionForm } from "./action-form";
import { ThemeToggle } from "./theme";
import type { ScopeSummary } from "../lib/api";

const PRIMARY = [
  ["overview", "Overview"],
  ["posts", "Posts"],
  ["audience", "Audience"],
  ["analyst", "AI Analyst"],
  ["accounts", "Accounts"],
] as const;

function scopeFromPath(path: string): string | undefined {
  return path.match(/^\/(?:scopes|workspaces)\/([^/]+)/)?.[1];
}

function sectionFromPath(path: string, scopeId: string | undefined): string {
  if (!scopeId) return "overview";
  if (path.startsWith(`/workspaces/${scopeId}`)) return "settings";
  return path.match(new RegExp(`^/scopes/${scopeId}/([^/]+)`))?.[1] ?? "overview";
}

function hrefFor(scope: ScopeSummary, section: string): string {
  if (section === "settings") return scope.kind === "WORKSPACE" ? `/workspaces/${scope.scopeId}` : `/scopes/${scope.scopeId}/settings`;
  return `/scopes/${scope.scopeId}/${section}`;
}

function canAddAccount(scope: ScopeSummary | undefined): boolean {
  return scope?.role === "OWNER" || scope?.role === "ADMIN" || scope?.role === "PERSONAL_OWNER";
}

export function Shell({ scopes, children }: { scopes: ScopeSummary[]; children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const scopeId = scopeFromPath(path);
  const scope = scopes.find((item) => item.scopeId === scopeId);
  const section = sectionFromPath(path, scope?.scopeId);
  return <div className={collapsed ? "shell is-collapsed" : "shell"}>
    <div className="side-slot">
      <aside className="side">
        <div className="side-head">
          <a className="brand" href="/scopes"><span className="brand-mark" aria-hidden="true" /><span className="brand-word">irl</span></a>
          <button type="button" className="icon-btn" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => setCollapsed((value) => !value)}><MenuIcon /></button>
        </div>
        {scope ? <nav className="nav" aria-label="Dashboard">
          <div className="nav-group">
            {PRIMARY.map(([key, label]) => <a key={key} href={hrefFor(scope, key)} aria-current={section === key ? "page" : undefined} title={label}><NavIcon name={key} /><span>{label}</span></a>)}
          </div>
          <div className="nav-group tail">
            <a href={hrefFor(scope, "settings")} aria-current={section === "settings" ? "page" : undefined} title="Settings"><NavIcon name="settings" /><span>Settings</span></a>
          </div>
        </nav> : <p className="muted">Choose a scope to open its analytics.</p>}
        <ActionForm endpoint="/api/v1/auth/logout" label="Sign out" redirectTo="/login" />
      </aside>
    </div>
    <div className="main-col">
      <header className="topbar">
        <div className="topbar-bar">
          <label className="scope-pill">
            <span className="scope-dot" aria-hidden="true" />
            <select aria-label="Scope" value={scope?.scopeId ?? ""} onChange={(event) => {
              const next = scopes.find((item) => item.scopeId === event.target.value);
              if (next) router.push(hrefFor(next, section));
            }}>
              <option value="" disabled>Choose a scope</option>
              {scopes.map((item) => <option key={item.scopeId} value={item.scopeId}>{item.name}</option>)}
            </select>
          </label>
        </div>
        <div className="topbar-actions">
          <ThemeToggle />
          {canAddAccount(scope) && scope && <a className="add-account" href={`/scopes/${scope.scopeId}/accounts#add-account`}>Add account</a>}
        </div>
      </header>
      <div className="canvas">{children}</div>
    </div>
  </div>;
}

function MenuIcon() {
  return <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4h11M2.5 8h11M2.5 12h11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>;
}

function NavIcon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    overview: "M3 3h4.2v4.2H3zM8.8 3H13v4.2H8.8zM3 8.8h4.2V13H3zM8.8 8.8H13V13H8.8z",
    posts: "M4 2.5h5.2L12.5 5.8V13.5H4zM9 2.8V6h3.2",
    audience: "M6 6.2a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM2.8 12.5c.4-2 1.7-3 3.2-3s2.8 1 3.2 3M11 6.1a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2zM10.2 9.6c1.2.3 2.1 1.2 2.5 2.9",
    analyst: "M8 2.2l1.1 3.3 3.3 1.1-3.3 1.1L8 11l-1.1-3.3L3.6 6.6l3.3-1.1z",
    accounts: "M8 8.2a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8zM3.2 13.2c.7-2.2 2.4-3.3 4.8-3.3s4.1 1.1 4.8 3.3",
    settings: "M8 10.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4zM8 1.8v1.6M8 12.6v1.6M2.4 4.6l1.4.8M12.2 10.6l1.4.8M2.4 11.4l1.4-.8M12.2 5.4l1.4-.8",
  };
  return <svg className="nav-icon" width="18" height="18" viewBox="0 0 16 16" aria-hidden="true"><path d={paths[name] ?? ""} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" /></svg>;
}
