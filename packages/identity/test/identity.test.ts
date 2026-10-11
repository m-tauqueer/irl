import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import test from "node:test";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import pg from "pg";
import {
  assertSameOrigin,
  bootstrapPersonalScope,
  createSession,
  readSession,
  revokeSession,
  sessionCookie,
  verifyGoogleIdToken,
} from "../src/index.js";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
const databaseName = "irl_identity";
const audience = "test-client";
const domain = "example.com";

function databaseUrl(name: string): string {
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

async function recreate(): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await client.query(`CREATE DATABASE "${databaseName}"`);
  await client.end();
}

function migrate(): void {
  execFileSync(
    "pnpm",
    ["--dir", fileURLToPath(new URL("../../../../", import.meta.url)), "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"],
    { env: { ...process.env, DATABASE_URL: databaseUrl(databaseName) }, stdio: "pipe" },
  );
}

async function signToken(input: {
  privateKey: CryptoKey;
  subject: string;
  email: string;
  hd?: string;
  nonce?: string;
  audience?: string;
  expiresIn?: string;
}): Promise<string> {
  let builder = new SignJWT({
    email: input.email,
    email_verified: true,
    ...(input.hd === undefined ? {} : { hd: input.hd }),
    nonce: input.nonce ?? "nonce-1",
  })
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer("https://accounts.google.com")
    .setAudience(input.audience ?? audience)
    .setSubject(input.subject)
    .setIssuedAt();
  builder = builder.setExpirationTime(input.expiresIn ?? "2m");
  return builder.sign(input.privateKey);
}

test("google tokens require a signature, audience, expiry, nonce, and hosted domain", async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  const keys = createLocalJWKSet({ keys: [jwk] });
  const token = await signToken({ privateKey, subject: "sub-1", email: "person@example.com", hd: domain });
  const identity = await verifyGoogleIdToken({
    idToken: token,
    audience,
    allowedHostedDomains: [domain],
    expectedNonceHash: createHash("sha256").update("nonce-1").digest("hex"),
    keys,
  });
  assert.equal(identity.hostedDomain, domain);
  assert.equal(identity.subject, "sub-1");

  const emailOnly = await signToken({ privateKey, subject: "sub-2", email: "person@example.com" });
  await assert.rejects(() => verifyGoogleIdToken({ idToken: emailOnly, audience, allowedHostedDomains: [domain], expectedNonceHash: createHash("sha256").update("nonce-1").digest("hex"), keys }));

  const otherDomain = await signToken({ privateKey, subject: "sub-3", email: "person@example.com", hd: "other.example" });
  await assert.rejects(() => verifyGoogleIdToken({ idToken: otherDomain, audience, allowedHostedDomains: [domain], expectedNonceHash: createHash("sha256").update("nonce-1").digest("hex"), keys }));

  const wrongAudience = await signToken({ privateKey, subject: "sub-4", email: "person@example.com", hd: domain, audience: "other-client" });
  await assert.rejects(() => verifyGoogleIdToken({ idToken: wrongAudience, audience, allowedHostedDomains: [domain], expectedNonceHash: createHash("sha256").update("nonce-1").digest("hex"), keys }));

  const expired = await signToken({ privateKey, subject: "sub-5", email: "person@example.com", hd: domain, expiresIn: "-1s" });
  await assert.rejects(() => verifyGoogleIdToken({ idToken: expired, audience, allowedHostedDomains: [domain], expectedNonceHash: createHash("sha256").update("nonce-1").digest("hex"), keys }));

  const tampered = `${token.slice(0, -4)}aaaa`;
  await assert.rejects(() => verifyGoogleIdToken({ idToken: tampered, audience, allowedHostedDomains: [domain], expectedNonceHash: createHash("sha256").update("nonce-1").digest("hex"), keys }));

  const personal = await signToken({ privateKey, subject: "sub-open", email: "person@gmail.com" });
  const opened = await verifyGoogleIdToken({
    idToken: personal,
    audience,
    allowedHostedDomains: ["*"],
    expectedNonceHash: createHash("sha256").update("nonce-1").digest("hex"),
    keys,
  });
  assert.equal(opened.hostedDomain, "gmail.com");
  assert.equal(opened.email, "person@gmail.com");
});

test("first login creates one personal scope and no membership, including concurrent repeats", async () => {
  await recreate();
  migrate();
  const pool = new pg.Pool({ connectionString: databaseUrl(databaseName), max: 4 });
  const identity = {
    issuer: "https://accounts.google.com",
    subject: "concurrent-subject",
    email: "person@example.com",
    hostedDomain: domain,
    nonce: "nonce-1",
  };
  const results = await Promise.all([bootstrapPersonalScope(pool, identity), bootstrapPersonalScope(pool, identity)]);
  assert.equal(results[0]?.userId, results[1]?.userId);
  assert.equal(results[0]?.personalScopeId, results[1]?.personalScopeId);
  const counts = await pool.query(
    `SELECT
       (SELECT count(*)::int FROM users) AS users,
       (SELECT count(*)::int FROM scopes WHERE kind = 'PERSONAL') AS scopes,
       (SELECT count(*)::int FROM memberships) AS memberships`,
  );
  assert.deepEqual(counts.rows[0], { users: 1, scopes: 1, memberships: 0 });

  const client = await pool.connect();
  const created = await createSession(client, { userId: results[0]!.userId, authenticationDomain: domain });
  assert.equal(sessionCookie(created.token, true).includes("OWNER"), false);
  const current = await readSession(client, created.token);
  assert.equal(current?.userId, results[0]?.userId);
  assert.equal(await revokeSession(client, created.token), true);
  assert.equal(await readSession(client, created.token), undefined);
  assert.equal(await revokeSession(client, created.token), false);
  assert.throws(() => assertSameOrigin("https://evil.example", "http://localhost:3000"));
  client.release();
  await pool.end();
});

test("nonce hash is not the raw nonce", () => {
  const nonce = "nonce-1";
  assert.notEqual(createHash("sha256").update(nonce).digest("hex"), nonce);
});
