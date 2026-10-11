import { createHash } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";

export const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"] as const;
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";

const remoteKeys = createRemoteJWKSet(new URL(GOOGLE_JWKS_URL));

export interface VerifiedGoogleIdentity {
  issuer: string;
  subject: string;
  email: string;
  hostedDomain: string;
  nonce: string;
}

export async function verifyGoogleIdToken(input: {
  idToken: string;
  audience: string;
  allowedHostedDomains: string[];
  expectedNonceHash: string;
  keys?: JWTVerifyGetKey;
}): Promise<VerifiedGoogleIdentity> {
  const open = allowsAnyHostedDomain(input.allowedHostedDomains);
  const { payload } = await jwtVerify(input.idToken, input.keys ?? remoteKeys, {
    issuer: [...GOOGLE_ISSUERS],
    audience: input.audience,
    algorithms: ["RS256"],
    requiredClaims: open
      ? ["iss", "aud", "sub", "iat", "exp", "nonce", "email", "email_verified"]
      : ["iss", "aud", "sub", "iat", "exp", "nonce", "email", "email_verified", "hd"],
  });
  if (payload.azp !== undefined && payload.azp !== input.audience) throw new Error("authorized party does not match");
  const hostedDomain = open ? readOpenDomain(payload) : readHostedDomain(payload);
  if (!open && !new Set(input.allowedHostedDomains.map((domain) => domain.toLowerCase())).has(hostedDomain)) {
    throw new Error("hosted domain is not allowed");
  }
  if (payload.email_verified !== true) {
    throw new Error("email is not verified");
  }
  const email = payload.email;
  const subject = payload.sub;
  const nonce = payload.nonce;
  if (typeof email !== "string" || !email.trim() || typeof subject !== "string" || !subject.trim() || typeof nonce !== "string" || !nonce.trim()) {
    throw new Error("identity claims are incomplete");
  }
  if (createHash("sha256").update(nonce).digest("hex") !== input.expectedNonceHash) {
    throw new Error("nonce does not match");
  }
  return {
    issuer: GOOGLE_ISSUERS[0],
    subject,
    email,
    hostedDomain,
    nonce,
  };
}

export function allowsAnyHostedDomain(domains: string[]): boolean {
  return domains.map((domain) => domain.toLowerCase()).includes("*");
}

function readOpenDomain(payload: JWTPayload): string {
  if (typeof payload.hd === "string" && payload.hd.trim() !== "") return payload.hd.toLowerCase();
  const email = payload.email;
  const domain = typeof email === "string" ? email.split("@")[1]?.toLowerCase() : undefined;
  if (!domain || !domain.includes(".")) throw new Error("identity claims are incomplete");
  return domain;
}

function readHostedDomain(payload: JWTPayload): string {
  if (typeof payload.hd !== "string" || payload.hd.trim() === "") {
    throw new Error("hosted domain is missing");
  }
  return payload.hd.toLowerCase();
}

export function googleAuthorizationUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
  hostedDomainHint?: string;
}): string {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", input.state);
  url.searchParams.set("nonce", input.nonce);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (input.hostedDomainHint) {
    url.searchParams.set("hd", input.hostedDomainHint);
  }
  return url.toString();
}

export async function exchangeAuthorizationCode(
  input: { code: string; clientId: string; clientSecret: string; redirectUri: string; codeVerifier: string },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const body = new URLSearchParams({
    code: input.code,
    client_id: input.clientId,
    client_secret: input.clientSecret,
    redirect_uri: input.redirectUri,
    grant_type: "authorization_code",
    code_verifier: input.codeVerifier,
  });
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error("token exchange failed");
  }
  const json = (await response.json()) as { id_token?: unknown };
  if (typeof json.id_token !== "string") {
    throw new Error("id token missing");
  }
  return json.id_token;
}
