"use client";
import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { Unavailable } from "./unavailable";

/** Without the scope list no page can name its scope, so scoped pages show the failure instead of unnamed figures. */
export function NamedScopeOnly({ children }: { children: ReactNode }) {
  return usePathname().startsWith("/scopes/") ? <Unavailable code="SERVICE_UNAVAILABLE" title="Workspace" /> : children;
}
