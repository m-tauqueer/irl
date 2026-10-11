import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import type { ArgumentsHost } from "@nestjs/common";
import { ContractError } from "@ca/contracts";
import { HttpContractFilter, readCookie, textField, uuid } from "../src/http-contract.js";
import { AuthController } from "../src/auth.controller.js";
import { ApiDatabase } from "../src/database.service.js";

Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: "postgresql://unused:unused@127.0.0.1:1/unused", APP_BASE_URL: "https://irl.example", API_BASE_URL: "http://127.0.0.1:3001",
  INSTALLATION_DEPLOYED_AT: "2026-10-07T00:00:00.000Z", SESSION_SECRET: "s".repeat(32),
  CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"), CREDENTIAL_ENCRYPTION_KEY_ID: "fixture",
  GOOGLE_CLIENT_ID: "fixture-client", GOOGLE_CLIENT_SECRET: "fixture-secret", GOOGLE_ALLOWED_HOSTED_DOMAINS: "example.com",
});
test("API inputs reject arrays, objects and invalid UUIDs before a database operation", () => {
  for (const value of [undefined, [], {}, "", "   ", 123]) assert.throws(() => textField(value), (error: unknown) => error instanceof ContractError && error.code === "VALIDATION_ERROR");
  assert.equal(textField(" Team ", 120), "Team");
  for (const value of [undefined, [], "another-user", "00000000"]) assert.throws(() => uuid(value), (error: unknown) => error instanceof ContractError && error.code === "VALIDATION_ERROR");
});
test("cookie parsing uses exact names and retains token values", () => {
  assert.equal(readCookie("other=x; irl_session=token==; next=y", "irl_session"), "token==");
  assert.equal(readCookie("not_irl_session=token", "irl_session"), undefined);
});
test("API errors distinguish authentication, validation, authorization and conflicts without leaking exceptions", () => {
  for (const [code, expected] of [["UNAUTHENTICATED", 401], ["VALIDATION_ERROR", 400], ["INSUFFICIENT_ROLE", 403], ["INVITE_INVALID", 404], ["CONFLICT", 409], ["ACCOUNT_OWNERSHIP_CONFLICT", 409], ["BUDGET_EXHAUSTED", 429]] as const) {
    let status = 0, body: unknown;
    const response = { status(value: number) { status = value; return { json(value: unknown) { body = value; } }; } };
    const host = { switchToHttp: () => ({ getResponse: () => response }) } as unknown as ArgumentsHost;
    new HttpContractFilter().catch(new ContractError(code), host);
    assert.equal(status, expected); assert.equal((body as { code: string }).code, code);
    new HttpContractFilter().catch(new Error("postgresql://operator:secret@example/db"), host);
    assert.equal(status, 500); assert.equal(JSON.stringify(body).includes("secret"), false);
  }
});
test("malformed or repeated Google callback parameters redirect safely without touching the database", async () => {
  const controller = new AuthController(new ApiDatabase());
  for (const state of [undefined, ["state", "state"], "other-state"]) {
    let redirect = "";
    await controller.callback("code", state as string | undefined, { headers: { cookie: "irl_login_state=state" } }, { setHeader() {}, redirect(url) { redirect = url; } });
    assert.equal(redirect, "https://irl.example/login/error?reason=state");
  }
});

// Boundary fixtures exercise the real controller/domain path. They do not
// establish database isolation or live OAuth access.
function databaseFixture(role = "OWNER") {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const userId = "00000000-0000-4000-8000-000000000001";
  const scopeId = "00000000-0000-4000-8000-000000000002";
  const client = { async query(sql: string, values: unknown[] = []) {
    calls.push({ sql, values });
    if (sql.startsWith("UPDATE sessions")) return { rowCount: 1, rows: [{ id: userId, user_id: userId, authentication_domain: "example.com" }] };
    if (sql.startsWith("SELECT email")) return { rowCount: 1, rows: [{ email: "owner@example.com", hosted_domain: "example.com" }] };
    if (sql.startsWith("SELECT kind")) return { rowCount: 1, rows: [{ kind: "WORKSPACE", personal_owner_user_id: null, lifecycle: "ACTIVE" }] };
    if (sql.startsWith("SELECT role, status")) return { rowCount: 1, rows: [{ role, status: "ACTIVE" }] };
    return { rowCount: 1, rows: [{ id: scopeId }] };
  }, release() {} };
  const pool = { connect: async () => client, query: client.query };
  return { database: { getPool: () => pool } as unknown as ApiDatabase, calls, scopeId };
}
const request = { headers: { cookie: "irl_session=fixture" }, header: (name: string) => name === "origin" ? "https://irl.example" : undefined, body: { email: "member@example.com", role: "MEMBER" } };
test("invite API exposes a usable one-time link while persisting only its hash", async () => {
  const { WorkspaceController } = await import("../src/workspace.controller.js");
  const { sha256 } = await import("@ca/identity");
  const fixture = databaseFixture();
  const result = await new WorkspaceController(fixture.database).invite(fixture.scopeId, request);
  assert.deepEqual(Object.keys(result).sort(), ["inviteId", "inviteUrl"]);
  assert.match(result.inviteUrl, /^https:\/\/irl\.example\/invites\/[A-Za-z0-9_-]{43}$/);
  const stored = fixture.calls.find((call) => call.sql.includes("INSERT INTO invites"));
  assert.equal(stored?.values[2], sha256(result.inviteUrl.split("/").at(-1)!));
  assert.equal(JSON.stringify(result).includes("token_hash"), false);
});
test("member invite requests are denied by the API even when bypassing hidden controls", async () => {
  const { WorkspaceController } = await import("../src/workspace.controller.js");
  const fixture = databaseFixture("MEMBER");
  await assert.rejects(new WorkspaceController(fixture.database).invite(fixture.scopeId, request), (error: unknown) => error instanceof ContractError && error.code === "INSUFFICIENT_ROLE");
  assert.equal(fixture.calls.some((call) => call.sql.includes("INSERT INTO invites")), false);
});
test("refresh does not reserve allowance or acknowledge a job before a collector exists", async () => {
  const { WorkspaceController } = await import("../src/workspace.controller.js");
  const fixture = databaseFixture("MEMBER");
  await assert.rejects(new WorkspaceController(fixture.database).refresh(fixture.scopeId, request), (error: unknown) => error instanceof ContractError && error.code === "CAPABILITY_UNAVAILABLE");
  assert.equal(fixture.calls.some((call) => call.sql.includes("INSERT INTO budget_reservations")), false);
});
test("Google login uses the public web callback and protects login state", async () => {
  const fixture = databaseFixture();
  let location = "", cookie: string | string[] = "";
  await new AuthController(fixture.database).start({ setHeader(_name, value) { cookie = value; }, redirect(value) { location = value; } });
  const url = new URL(location);
  assert.equal(url.searchParams.get("redirect_uri"), "https://irl.example/api/v1/auth/google/callback");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.match(String(cookie), /HttpOnly; SameSite=Lax; Max-Age=600; Secure/);
  const stored = fixture.calls.find((call) => call.sql.includes("INSERT INTO login_attempts"));
  assert.notEqual(stored?.values[1], url.searchParams.get("state"));
  assert.notEqual(stored?.values[2], url.searchParams.get("nonce"));
});

test("invitation login continuation is bound to state and encrypted instead of storing a raw bearer link", async () => {
  const { decryptString } = await import("@ca/identity");
  const fixture = databaseFixture();
  const returnTo = `/invites/${"a".repeat(43)}`;
  await new AuthController(fixture.database).start({ setHeader() {}, redirect() {} }, returnTo);
  const stored = fixture.calls.find((call) => call.sql.includes("INSERT INTO login_attempts"));
  assert.ok(Buffer.isBuffer(stored?.values[4]));
  assert.equal(decryptString(process.env.CREDENTIAL_ENCRYPTION_KEY!, stored!.values[4] as Buffer), returnTo);
  assert.equal(JSON.stringify(stored?.values).includes(returnTo), false);
});
test("login continuation rejects arbitrary paths, external URLs and query arrays", async () => {
  for (const returnTo of ["https://evil.example", "//evil.example", "/personal", "/invites/../settings", ["/invites/" + "a".repeat(43)]]) {
    const fixture = databaseFixture();
    await new AuthController(fixture.database).start({ setHeader() {}, redirect() {} }, returnTo as string);
    assert.equal(fixture.calls.find((call) => call.sql.includes("INSERT INTO login_attempts"))?.values[4], null);
  }
});
