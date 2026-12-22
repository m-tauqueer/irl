import { WORKSPACE_SETTING_FIELDS } from "@ca/contracts";

export const OPERATOR_ENV_KEYS = [
  "NODE_ENV",
  "DATABASE_URL",
  "APP_BASE_URL",
  "API_BASE_URL",
  "API_INTERNAL_URL",
  "INSTALLATION_DEPLOYED_AT",
  "SESSION_SECRET",
  "CREDENTIAL_ENCRYPTION_KEY",
  "CREDENTIAL_ENCRYPTION_KEY_ID",
  "CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_ALLOWED_HOSTED_DOMAINS",
  "X_CLIENT_ID",
  "X_CLIENT_SECRET",
  "X_LIVE_READS",
  "LINKEDIN_CLIENT_ID",
  "LINKEDIN_CLIENT_SECRET",
  "META_APP_ID",
  "META_APP_SECRET",
  "AI_ENABLED",
  "AI_PROVIDER",
  "AI_MODEL",
  "AI_API_KEY",
  "AI_LIVE_DISPATCH",
  "PAID_COLLECTION_ENABLED",
  "AUTO_RECHARGE",
] as const;

export type OperatorEnvKey = (typeof OPERATOR_ENV_KEYS)[number];

export interface OperatorConfig {
  nodeEnv: "development" | "test" | "production";
  databaseUrl: string;
  appBaseUrl: string;
  apiBaseUrl: string;
  installationDeployedAt: string;
  sessionSecret: string;
  credentialEncryptionKey: string;
  credentialEncryptionKeyId: string;
  /** Retired keys kept for decryption until re-encryption finishes: `id:base64key,id:base64key`. */
  credentialEncryptionPreviousKeys?: string;
  googleClientId: string;
  googleClientSecret: string;
  googleAllowedHostedDomains: string[];
  xClientId?: string;
  xClientSecret?: string;
  /** The separate opt-in for reading X (decision 0023). A configured X login alone never reads anything. */
  xLiveReads: boolean;
  linkedinClientId?: string;
  linkedinClientSecret?: string;
  metaAppId?: string;
  metaAppSecret?: string;
  aiEnabled: boolean;
  aiProvider?: "claude" | "openai";
  aiModel?: string;
  aiApiKey?: string;
  /** The separate opt-in for real model calls (decision 0019). AI_ENABLED alone never sends one. */
  aiLiveDispatch: boolean;
  paidCollectionEnabled: boolean;
}

const SECRET_PUBLIC_KEYS = [
  "NEXT_PUBLIC_DATABASE_URL",
  "NEXT_PUBLIC_SESSION_SECRET",
  "NEXT_PUBLIC_CREDENTIAL_ENCRYPTION_KEY",
  "NEXT_PUBLIC_CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS",
  "NEXT_PUBLIC_GOOGLE_CLIENT_SECRET",
  "NEXT_PUBLIC_AI_API_KEY",
  "NEXT_PUBLIC_X_CLIENT_SECRET",
  "NEXT_PUBLIC_LINKEDIN_CLIENT_SECRET",
  "NEXT_PUBLIC_META_APP_SECRET",
];

export class ConfigError extends Error {
  readonly keys: string[];

  constructor(keys: string[]) {
    super("Operator configuration is incomplete.");
    this.name = "ConfigError";
    this.keys = keys;
  }
}

export function loadOperatorConfig(env: Record<string, string | undefined> = process.env): OperatorConfig {
  assertWorkspaceSettingsStayOutOfEnv();
  const invalid = SECRET_PUBLIC_KEYS.filter((key) => env[key] !== undefined && env[key] !== "");
  if (env.AUTO_RECHARGE !== undefined && env.AUTO_RECHARGE !== "false") {
    invalid.push("AUTO_RECHARGE");
  }
  const nodeEnv = parseNodeEnv(env.NODE_ENV);
  const required = [
    "DATABASE_URL",
    "APP_BASE_URL",
    "API_BASE_URL",
    "INSTALLATION_DEPLOYED_AT",
    "SESSION_SECRET",
    "CREDENTIAL_ENCRYPTION_KEY",
    "CREDENTIAL_ENCRYPTION_KEY_ID",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_ALLOWED_HOSTED_DOMAINS",
  ] as const;
  for (const key of required) {
    if (!present(env[key])) {
      invalid.push(key);
    }
  }
  if (nodeEnv === undefined && present(env.NODE_ENV)) {
    invalid.push("NODE_ENV");
  }
  if (!present(env.NODE_ENV)) {
    invalid.push("NODE_ENV");
  }
  const deployedAt = parseInstant(env.INSTALLATION_DEPLOYED_AT);
  if (present(env.INSTALLATION_DEPLOYED_AT) && deployedAt === undefined) {
    invalid.push("INSTALLATION_DEPLOYED_AT");
  }
  if (present(env.APP_BASE_URL) && !isHttpUrl(env.APP_BASE_URL)) {
    invalid.push("APP_BASE_URL");
  }
  if (nodeEnv === "production" && isHttpUrl(env.APP_BASE_URL)) {
    const publicUrl = new URL(env.APP_BASE_URL!);
    if (publicUrl.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(publicUrl.hostname)) invalid.push("APP_BASE_URL");
  }
  if (present(env.API_BASE_URL) && !isHttpUrl(env.API_BASE_URL)) {
    invalid.push("API_BASE_URL");
  }
  if (present(env.DATABASE_URL) && !env.DATABASE_URL?.startsWith("postgresql://") && !env.DATABASE_URL?.startsWith("postgres://")) {
    invalid.push("DATABASE_URL");
  }
  if (present(env.SESSION_SECRET) && (env.SESSION_SECRET ?? "").length < 32) {
    invalid.push("SESSION_SECRET");
  }
  if (present(env.CREDENTIAL_ENCRYPTION_KEY) && !isAes256Key(env.CREDENTIAL_ENCRYPTION_KEY)) {
    invalid.push("CREDENTIAL_ENCRYPTION_KEY");
  }
  if (present(env.CREDENTIAL_ENCRYPTION_KEY_ID) && !KEY_ID.test(env.CREDENTIAL_ENCRYPTION_KEY_ID ?? "")) {
    invalid.push("CREDENTIAL_ENCRYPTION_KEY_ID");
  }
  if (present(env.CREDENTIAL_ENCRYPTION_KEY) && env.CREDENTIAL_ENCRYPTION_KEY === env.SESSION_SECRET) {
    invalid.push("CREDENTIAL_ENCRYPTION_KEY");
  }
  if (present(env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS) && !validPreviousKeys(env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS!, env.CREDENTIAL_ENCRYPTION_KEY_ID)) {
    invalid.push("CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS");
  }
  const domains = parseDomains(env.GOOGLE_ALLOWED_HOSTED_DOMAINS);
  if (nodeEnv === "production" && domains?.includes("*")) invalid.push("GOOGLE_ALLOWED_HOSTED_DOMAINS");
  if (present(env.GOOGLE_ALLOWED_HOSTED_DOMAINS) && domains === undefined) {
    invalid.push("GOOGLE_ALLOWED_HOSTED_DOMAINS");
  }
  invalid.push(...pair(env, "X_CLIENT_ID", "X_CLIENT_SECRET"));
  invalid.push(...pair(env, "LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"));
  invalid.push(...pair(env, "META_APP_ID", "META_APP_SECRET"));

  const aiEnabled = env.AI_ENABLED === "true";
  if (env.AI_ENABLED !== undefined && env.AI_ENABLED !== "true" && env.AI_ENABLED !== "false") {
    invalid.push("AI_ENABLED");
  }
  if (aiEnabled) {
    if (env.AI_PROVIDER !== "claude" && env.AI_PROVIDER !== "openai") {
      invalid.push("AI_PROVIDER");
    }
    if (!present(env.AI_MODEL)) {
      invalid.push("AI_MODEL");
    }
    if (!present(env.AI_API_KEY)) {
      invalid.push("AI_API_KEY");
    }
  }
  const aiLiveDispatch = env.AI_LIVE_DISPATCH === "true";
  if ((env.AI_LIVE_DISPATCH !== undefined && env.AI_LIVE_DISPATCH !== "true" && env.AI_LIVE_DISPATCH !== "false") || (aiLiveDispatch && !aiEnabled)) {
    invalid.push("AI_LIVE_DISPATCH");
  }
  const paidCollectionEnabled = env.PAID_COLLECTION_ENABLED === "true";
  if (env.PAID_COLLECTION_ENABLED !== undefined && env.PAID_COLLECTION_ENABLED !== "true" && env.PAID_COLLECTION_ENABLED !== "false") {
    invalid.push("PAID_COLLECTION_ENABLED");
  }

  // Reading X needs its own switch and a configured login, and never runs next to paid collection.
  const xLiveReads = env.X_LIVE_READS === "true";
  if ((env.X_LIVE_READS !== undefined && env.X_LIVE_READS !== "true" && env.X_LIVE_READS !== "false") || (xLiveReads && (!present(env.X_CLIENT_ID) || !present(env.X_CLIENT_SECRET) || paidCollectionEnabled))) {
    invalid.push("X_LIVE_READS");
  }

  const unique = [...new Set(invalid)];
  if (unique.length > 0 || nodeEnv === undefined || deployedAt === undefined || domains === undefined) {
    throw new ConfigError(unique.length > 0 ? unique : ["OPERATOR_CONFIG"]);
  }

  return {
    nodeEnv,
    databaseUrl: env.DATABASE_URL ?? "",
    appBaseUrl: new URL(env.APP_BASE_URL ?? "").origin,
    apiBaseUrl: new URL(env.API_BASE_URL ?? "").origin,
    installationDeployedAt: deployedAt,
    sessionSecret: env.SESSION_SECRET ?? "",
    credentialEncryptionKey: env.CREDENTIAL_ENCRYPTION_KEY ?? "",
    credentialEncryptionKeyId: env.CREDENTIAL_ENCRYPTION_KEY_ID ?? "",
    ...(present(env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS) ? { credentialEncryptionPreviousKeys: env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS } : {}),
    googleClientId: env.GOOGLE_CLIENT_ID ?? "",
    googleClientSecret: env.GOOGLE_CLIENT_SECRET ?? "",
    googleAllowedHostedDomains: domains,
    ...(present(env.X_CLIENT_ID) ? { xClientId: env.X_CLIENT_ID, xClientSecret: env.X_CLIENT_SECRET } : {}),
    xLiveReads,
    ...(present(env.LINKEDIN_CLIENT_ID)
      ? { linkedinClientId: env.LINKEDIN_CLIENT_ID, linkedinClientSecret: env.LINKEDIN_CLIENT_SECRET }
      : {}),
    ...(present(env.META_APP_ID) ? { metaAppId: env.META_APP_ID, metaAppSecret: env.META_APP_SECRET } : {}),
    aiEnabled,
    ...(aiEnabled ? { aiProvider: env.AI_PROVIDER as "claude" | "openai", aiModel: env.AI_MODEL, aiApiKey: env.AI_API_KEY } : {}),
    aiLiveDispatch,
    paidCollectionEnabled,
  };
}

function assertWorkspaceSettingsStayOutOfEnv(): void {
  const operator = new Set<string>(OPERATOR_ENV_KEYS);
  for (const field of WORKSPACE_SETTING_FIELDS) {
    if (operator.has(field)) {
      throw new ConfigError([field]);
    }
  }
}

function present(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== "";
}

function parseNodeEnv(value: string | undefined): OperatorConfig["nodeEnv"] | undefined {
  if (value === "development" || value === "test" || value === "production") {
    return value;
  }
  return undefined;
}

function parseInstant(value: string | undefined): string | undefined {
  if (!present(value) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) {
    return undefined;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 19) !== value.slice(0, 19)) {
    return undefined;
  }
  return parsed.toISOString();
}

function isHttpUrl(value: string | undefined): boolean {
  if (!present(value)) {
    return false;
  }
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash;
  } catch {
    return false;
  }
}

const KEY_ID = /^[A-Za-z0-9._-]{1,64}$/;

function validPreviousKeys(value: string, activeKeyId: string | undefined): boolean {
  const ids = new Set<string>([activeKeyId ?? ""]);
  for (const entry of value.split(",").map((item) => item.trim()).filter(Boolean)) {
    const separator = entry.indexOf(":");
    const id = entry.slice(0, separator);
    if (separator < 1 || !KEY_ID.test(id) || ids.has(id) || !isAes256Key(entry.slice(separator + 1))) return false;
    ids.add(id);
  }
  return ids.size > 1;
}

function isAes256Key(value: string | undefined): boolean {
  if (!present(value)) {
    return false;
  }
  try {
    return Buffer.from(value, "base64").length === 32;
  } catch {
    return false;
  }
}

function parseDomains(value: string | undefined): string[] | undefined {
  if (!present(value)) {
    return undefined;
  }
  const domains = value.split(",").map((domain) => domain.trim().toLowerCase());
  if (domains.length === 1 && domains[0] === "*") {
    return domains;
  }
  if (domains.length === 0 || domains.some((domain) => !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain))) {
    return undefined;
  }
  return domains;
}

function pair(env: Record<string, string | undefined>, left: OperatorEnvKey, right: OperatorEnvKey): string[] {
  const hasLeft = present(env[left]);
  const hasRight = present(env[right]);
  if (hasLeft === hasRight) {
    return [];
  }
  return [hasLeft ? right : left];
}
