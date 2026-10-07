export const API_PREFIX = "/api/v1" as const;

export const PRODUCT_NAME = "irl" as const;

export type ScopeKind = "PERSONAL" | "WORKSPACE";

export type WorkspaceRole = "OWNER" | "ADMIN" | "MEMBER";

export type ServiceName = "web" | "api" | "worker";
