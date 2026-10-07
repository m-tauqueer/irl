import { parseScopeId, type ScopeKind, type WorkspaceRole } from "@ca/contracts";

export interface ScopeRef {
  scopeId: string;
  kind: ScopeKind;
}

export interface ActorContext {
  userId: string;
  scope: ScopeRef;
  role: WorkspaceRole | "PERSONAL_OWNER";
}

export function requiresExplicitScope(scopeId: string | undefined): string {
  return parseScopeId(scopeId);
}
