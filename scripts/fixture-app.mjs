import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

/**
 * The built web app and the real API on a disposable database (dropped and recreated on every start) with fixture
 * sessions. Configuration comes from this process only; no .env file is read. Needs `pnpm build` first.
 */
export async function startFixtureApp({ databaseName = "irl_fixture_app", webPort = 3100, apiPort = 3101, quiet = false, writeReports = false, ai = "fixture", x = "unset" } = {}) {
  if (!/^irl_fixture\w*$/.test(databaseName)) throw new Error("the database name must start with irl_fixture");
  const pg = createRequire(join(root, "apps/api/package.json"))("pg");
  const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://irl:irl_local_test@127.0.0.1:5433/postgres";
  const databaseUrl = new URL(adminUrl);
  databaseUrl.pathname = `/${databaseName}`;
  const admin = async (...statements) => {
    const client = new pg.Client({ connectionString: adminUrl });
    await client.connect();
    try { for (const statement of statements) await client.query(statement); } finally { await client.end(); }
  };
  const base = `http://127.0.0.1:${webPort}`;
  const directory = mkdtempSync(join(tmpdir(), "irl-fixture-"));
  const idsFile = join(directory, "ids.json");
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test", DATABASE_URL: databaseUrl.toString(),
    APP_BASE_URL: base, API_BASE_URL: `http://127.0.0.1:${apiPort}`, API_INTERNAL_URL: `http://127.0.0.1:${apiPort}`,
    INSTALLATION_DEPLOYED_AT: "2026-01-01T00:00:00.000Z", SESSION_SECRET: "fixture-only-".padEnd(32, "0"),
    CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"), CREDENTIAL_ENCRYPTION_KEY_ID: "fixture",
    GOOGLE_CLIENT_ID: "fixture-client", GOOGLE_CLIENT_SECRET: "fixture-secret", GOOGLE_ALLOWED_HOSTED_DOMAINS: "example.com",
    IRL_FIXTURE_IDS: idsFile, IRL_FIXTURE_WRITE_REPORTS: String(writeReports), IRL_FIXTURE_AI: ai, IRL_FIXTURE_X_CHECK: x === "off" ? "off" : "on",
    ...(x === "unset" ? {} : { X_CLIENT_ID: "fixture-x", X_CLIENT_SECRET: "fixture-x-secret" }), IRL_UI_GALLERY: "true", NEXT_TELEMETRY_DISABLED: "1",
  };
  await admin(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`, `CREATE DATABASE "${databaseName}"`);
  execFileSync("pnpm", ["--dir", root, "--filter", "@ca/database", "exec", "prisma", "migrate", "deploy"], { env, stdio: "pipe" });
  // `pnpm verify` compiles once, because journeys that start together would overwrite each other's files.
  if (process.env.IRL_FIXTURE_PREBUILT !== "true") execFileSync("pnpm", ["--dir", root, "--filter", "@ca/api", "exec", "tsc", "-p", "tsconfig.test.json"], { env, stdio: "inherit" });

  const children = [];
  const start = (command, args, cwd, extra) => {
    const child = spawn(command, args, { cwd, env: { ...env, ...extra }, stdio: ["ignore", quiet ? "ignore" : "inherit", "inherit"] });
    children.push(child);
    return child;
  };
  const stopChild = (child) => child.exitCode !== null || child.signalCode !== null ? undefined : new Promise((resolve) => {
    const force = setTimeout(() => child.kill("SIGKILL"), 8000);
    child.once("exit", () => { clearTimeout(force); resolve(); });
    child.kill("SIGTERM");
  });
  const stop = async () => {
    for (const child of children) await stopChild(child);
    rmSync(directory, { recursive: true, force: true });
    await admin(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  };
  const answers = async (url, child) => {
    for (let attempt = 0; attempt < 240; attempt += 1) {
      if (child.exitCode !== null) throw new Error(`a fixture process exited with ${child.exitCode}`);
      try { await fetch(url); return; } catch { await new Promise((resolve) => setTimeout(resolve, 250)); }
    }
    throw new Error(`no answer from ${url}`);
  };
  try {
    const api = start(process.execPath, ["dist-test/test/fixture/server.js"], join(root, "apps/api"), { PORT: String(apiPort) });
    await answers(`http://127.0.0.1:${apiPort}/api/v1/scopes`, api);
    const web = start(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(webPort)], join(root, "apps/web"), { NODE_ENV: "production" });
    await answers(`${base}/login`, web);
    return { base, api: `http://127.0.0.1:${apiPort}/api/v1`, databaseUrl: databaseUrl.toString(), ids: JSON.parse(readFileSync(idsFile, "utf8")), stopApi: () => stopChild(api), stop };
  } catch (error) { await stop(); throw error; }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const app = await startFixtureApp({ quiet: true, writeReports: true });
  process.stdout.write(`Fixture app: ${app.base}\n${["alice (owner)", "bo (admin)", "cleo (member)", "dana (member)"].map((name) => `  ${name}: ${app.base}/api/v1/fixture/login?as=${name.split(" ")[0]}`).join("\n")}\nCtrl+C stops both processes and drops the database.\n`);
  const end = async () => { await app.stop(); process.exit(0); };
  process.once("SIGINT", end);
  process.once("SIGTERM", end);
}
