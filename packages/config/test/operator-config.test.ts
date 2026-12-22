import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ConfigError, loadOperatorConfig } from "../src/index.js";

function findExampleEnv(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(dir, ".env.example");
    if (existsSync(candidate)) {
      return candidate;
    }
    dir = dirname(dir);
  }
  throw new Error("missing example configuration");
}

function validEnv(): Record<string, string> {
  return {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://irl:irl@localhost:5432/irl",
    APP_BASE_URL: "http://localhost:3000",
    API_BASE_URL: "http://localhost:3001",
    INSTALLATION_DEPLOYED_AT: "2026-10-07T00:00:00.000Z",
    SESSION_SECRET: "s".repeat(32),
    CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    CREDENTIAL_ENCRYPTION_KEY_ID: "local-1",
    GOOGLE_CLIENT_ID: "google-client",
    GOOGLE_CLIENT_SECRET: "google-secret",
    GOOGLE_ALLOWED_HOSTED_DOMAINS: "example.com",
  };
}

test("a star allowlist accepts any hosted domain", () => {
  const config = loadOperatorConfig({ ...validEnv(), GOOGLE_ALLOWED_HOSTED_DOMAINS: "*" });
  assert.deepEqual(config.googleAllowedHostedDomains, ["*"]);
});

test("valid operator configuration loads and leaves paid collection off", () => {
  const config = loadOperatorConfig(validEnv());
  assert.equal(config.aiEnabled, false);
  assert.equal(config.paidCollectionEnabled, false);
  assert.equal(config.installationDeployedAt, "2026-10-07T00:00:00.000Z");
  assert.deepEqual(config.googleAllowedHostedDomains, ["example.com"]);
  assert.equal(config.xClientId, undefined);
});

test("absent critical configuration fails closed without echoing values", () => {
  const env = validEnv();
  delete env.DATABASE_URL;
  env.SESSION_SECRET = "too-short";
  assert.throws(
    () => loadOperatorConfig(env),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.deepEqual(error.keys.sort(), ["DATABASE_URL", "SESSION_SECRET"]);
      assert.equal(error.message.includes("too-short"), false);
      assert.equal(JSON.stringify(error.keys).includes("google-secret"), false);
      return true;
    },
  );
});

test("optional provider credentials can be absent, but a partial pair fails", () => {
  const missingX = validEnv();
  const config = loadOperatorConfig(missingX);
  assert.equal(config.xClientSecret, undefined);

  const partial = validEnv();
  partial.X_CLIENT_ID = "x-client";
  assert.throws(() => loadOperatorConfig(partial), (error: unknown) => error instanceof ConfigError && error.keys.includes("X_CLIENT_SECRET"));
});

test("enabled AI requires one provider and a key; disabled AI does not", () => {
  const disabled = validEnv();
  assert.equal(loadOperatorConfig(disabled).aiApiKey, undefined);

  const enabled = validEnv();
  enabled.AI_ENABLED = "true";
  enabled.AI_PROVIDER = "claude";
  enabled.AI_MODEL = "claude-test";
  assert.throws(() => loadOperatorConfig(enabled), (error: unknown) => error instanceof ConfigError && error.keys.includes("AI_API_KEY"));

  enabled.AI_API_KEY = "test-key";
  assert.equal(loadOperatorConfig(enabled).aiProvider, "claude");
});

test("automatic recharge cannot be turned on through configuration", () => {
  const env = validEnv();
  env.AUTO_RECHARGE = "true";
  assert.throws(() => loadOperatorConfig(env), (error: unknown) => error instanceof ConfigError && error.keys.includes("AUTO_RECHARGE"));
});

test("public environment names cannot carry secrets", () => {
  const env = validEnv();
  env.NEXT_PUBLIC_SESSION_SECRET = "s".repeat(32);
  assert.throws(
    () => loadOperatorConfig(env),
    (error: unknown) => error instanceof ConfigError && error.keys.includes("NEXT_PUBLIC_SESSION_SECRET"),
  );
});

test("the checked-in example is not a working configuration", () => {
  const example = readFileSync(findExampleEnv(), "utf8");
  const env: Record<string, string> = {};
  for (const line of example.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      continue;
    }
    const separator = trimmed.indexOf("=");
    env[trimmed.slice(0, separator)] = trimmed.slice(separator + 1);
  }
  assert.throws(() => loadOperatorConfig(env), ConfigError);
});

test("workspace setting fields are not operator environment keys", () => {
  const env = validEnv();
  env.manualCooldown = "15m";
  const config = loadOperatorConfig(env);
  assert.equal(JSON.stringify(config).includes("15m"), false);
});


test("browser base URLs normalize trailing slashes and reject credentials and path components", () => {
  const env = validEnv();
  env.APP_BASE_URL = "https://irl.example/";
  assert.equal(loadOperatorConfig(env).appBaseUrl, "https://irl.example");
  for (const url of ["https://user:secret@irl.example", "https://irl.example/path", "https://irl.example?token=secret", "https://irl.example/#token"]) {
    assert.throws(() => loadOperatorConfig({ ...env, APP_BASE_URL: url }), ConfigError);
  }
});
test("all configured provider secrets are rejected in public Next environment variables", () => {
  for (const key of ["NEXT_PUBLIC_LINKEDIN_CLIENT_SECRET", "NEXT_PUBLIC_META_APP_SECRET"]) {
    assert.throws(() => loadOperatorConfig({ ...validEnv(), [key]: "a-secret" }), (error: unknown) => error instanceof ConfigError && error.keys.includes(key));
  }
});

test("deployment cutoff rejects calendar dates that JavaScript would silently roll forward", () => {
  assert.throws(() => loadOperatorConfig({ ...validEnv(), INSTALLATION_DEPLOYED_AT: "2026-02-30T00:00:00.000Z" }), (error: unknown) => error instanceof ConfigError && error.keys.includes("INSTALLATION_DEPLOYED_AT"));
});

test("production company origins require HTTPS while loopback development remains usable", () => {
  const env = { ...validEnv(), NODE_ENV: "production", APP_BASE_URL: "http://company.example" };
  assert.throws(() => loadOperatorConfig(env), (error: unknown) => error instanceof ConfigError && error.keys.includes("APP_BASE_URL"));
  assert.doesNotThrow(() => loadOperatorConfig({ ...env, APP_BASE_URL: "https://company.example" }));
  assert.doesNotThrow(() => loadOperatorConfig({ ...env, APP_BASE_URL: "http://localhost:3000" }));
});

test("development wildcard login is rejected in production", () => {
  assert.throws(() => loadOperatorConfig({ ...validEnv(), NODE_ENV: "production", GOOGLE_ALLOWED_HOSTED_DOMAINS: "*" }), (error: unknown) => error instanceof ConfigError && error.keys.includes("GOOGLE_ALLOWED_HOSTED_DOMAINS"));
});

test("credential keys are required in production and rotation keys are validated without echoing them", () => {
  const production = { ...validEnv(), NODE_ENV: "production" };
  delete (production as Record<string, string | undefined>).CREDENTIAL_ENCRYPTION_KEY;
  assert.throws(() => loadOperatorConfig(production), (error: unknown) => error instanceof ConfigError && error.keys.includes("CREDENTIAL_ENCRYPTION_KEY"));
  const previous = `local-0:${Buffer.alloc(32, 3).toString("base64")}`;
  assert.equal(loadOperatorConfig({ ...validEnv(), CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS: previous }).credentialEncryptionPreviousKeys, previous);
  assert.equal(loadOperatorConfig(validEnv()).credentialEncryptionPreviousKeys, undefined);
  const secretKey = Buffer.alloc(32, 5).toString("base64");
  for (const bad of [`local-1:${secretKey}`, "local-0:short", `bad id:${secretKey}`, `${previous},${previous}`, secretKey]) {
    assert.throws(
      () => loadOperatorConfig({ ...validEnv(), CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS: bad }),
      (error: unknown) => error instanceof ConfigError && error.keys.includes("CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS") && !error.message.includes(secretKey) && !JSON.stringify(error.keys).includes(secretKey),
    );
  }
  const shared = Buffer.alloc(32, 8).toString("base64");
  assert.throws(
    () => loadOperatorConfig({ ...validEnv(), SESSION_SECRET: shared, CREDENTIAL_ENCRYPTION_KEY: shared }),
    (error: unknown) => error instanceof ConfigError && error.keys.includes("CREDENTIAL_ENCRYPTION_KEY"),
  );
  assert.throws(
    () => loadOperatorConfig({ ...validEnv(), NEXT_PUBLIC_CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS: previous }),
    (error: unknown) => error instanceof ConfigError && error.keys.includes("NEXT_PUBLIC_CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS"),
  );
});

test("live model calls need their own switch; AI_ENABLED alone leaves it off", () => {
  const ai = { ...validEnv(), AI_ENABLED: "true", AI_PROVIDER: "claude", AI_MODEL: "claude-test", AI_API_KEY: "test-key" };
  assert.equal(loadOperatorConfig(ai).aiLiveDispatch, false);
  assert.equal(loadOperatorConfig({ ...ai, AI_LIVE_DISPATCH: "false" }).aiLiveDispatch, false);
  assert.equal(loadOperatorConfig({ ...ai, AI_LIVE_DISPATCH: "true" }).aiLiveDispatch, true);
  for (const env of [{ ...ai, AI_LIVE_DISPATCH: "yes" }, { ...ai, AI_LIVE_DISPATCH: "" }, { ...validEnv(), AI_ENABLED: "false", AI_LIVE_DISPATCH: "true" }]) {
    assert.throws(() => loadOperatorConfig(env), (error: unknown) => error instanceof ConfigError && error.keys.includes("AI_LIVE_DISPATCH"));
  }
});

test("reading X is a second switch: off by default, never without a configured login or next to paid collection", () => {
  const x = { ...validEnv(), X_CLIENT_ID: "id", X_CLIENT_SECRET: "secret" };
  assert.equal(loadOperatorConfig(validEnv()).xLiveReads, false);
  assert.equal(loadOperatorConfig(x).xLiveReads, false);
  assert.equal(loadOperatorConfig({ ...x, X_LIVE_READS: "false" }).xLiveReads, false);
  assert.equal(loadOperatorConfig({ ...x, X_LIVE_READS: "true" }).xLiveReads, true);
  for (const env of [{ ...x, X_LIVE_READS: "yes" }, { ...x, X_LIVE_READS: "" }, { ...validEnv(), X_LIVE_READS: "true" }, { ...x, X_LIVE_READS: "true", PAID_COLLECTION_ENABLED: "true" }]) {
    assert.throws(() => loadOperatorConfig(env), (error: unknown) => error instanceof ConfigError && error.keys.includes("X_LIVE_READS"));
  }
});
