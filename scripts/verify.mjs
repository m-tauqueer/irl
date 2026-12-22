// Runs every check that `typecheck`, `lint`, `test`, `build`, `verify:gate` and `test:db:offline` run, overlapping
// the independent ones. `--browser` adds the browser journeys. Build and test compilation finish first, so no check
// reads files another is writing. Each test file owns its database; each browser file gets its own ports.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const logs = mkdtempSync(join(process.env.VERIFY_LOG_DIR ?? tmpdir(), "irl-verify-"));
const failed = [];
const counts = { pass: 0, fail: 0, cancelled: 0, skipped: 0 };

function run(name, command, args, { cwd = root, env = {} } = {}) {
  const started = Date.now();
  return new Promise((resolve) => {
    let output = "";
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env } });
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("error", (error) => { output += String(error); });
    child.on("close", (code) => {
      writeFileSync(join(logs, `${name.replace(/\W+/g, "-")}.log`), output);
      for (const [, key, value] of output.matchAll(/^ℹ (pass|fail|cancelled|skipped) (\d+)$/gm)) counts[key] += Number(value);
      console.log(`${code === 0 ? "ok  " : "FAIL"} ${name} ${((Date.now() - started) / 1000).toFixed(1)}s`);
      if (code !== 0) { failed.push(name); console.log(output.split("\n").slice(-40).join("\n")); }
      resolve();
    });
  });
}

async function pool(limit, tasks) {
  const queue = [...tasks];
  await Promise.all(Array.from({ length: limit }, async () => { while (queue.length) await queue.shift()(); }));
}

function finish() {
  console.log(`tests: ${counts.pass} passed, ${counts.fail} failed, ${counts.cancelled} cancelled, ${counts.skipped} skipped`);
  console.log(`logs: ${logs}`);
  if (failed.length) { console.log(`failed: ${failed.join(", ")}`); process.exit(1); }
}

const packages = ["apps", "packages"].flatMap((group) => readdirSync(join(root, group)).map((name) => join(root, group, name)))
  .filter((path) => existsSync(join(path, "package.json")))
  .map((path) => ({ path, ...JSON.parse(readFileSync(join(path, "package.json"), "utf8")) }));

await run("build", "pnpm", ["build"]);
if (failed.length) { finish(); }
const tested = packages.filter((item) => item.scripts?.test);
await pool(4, tested.filter((item) => existsSync(join(item.path, "tsconfig.test.json"))).map((item) => () =>
  run(`compile tests ${item.name}`, "pnpm", ["exec", "tsc", "-p", "tsconfig.test.json"], { cwd: item.path })));
if (failed.length) { finish(); }

// The slowest suites go first; at most four checks and three files per suite run at once.
const order = ["@ca/identity", "@ca/queue", "@ca/database"];
const rank = (item) => { const index = order.indexOf(item.name); return index < 0 ? order.length : index; };
const suites = tested.sort((a, b) => rank(a) - rank(b)).map((item) => {
  // Reuse the package's own runner arguments, without its compile steps.
  const runner = item.scripts.test.split("&&").at(-1).trim();
  if (!runner.startsWith("node ")) throw new Error(`${item.name}: unexpected test script`);
  const command = runner.replace("--test-concurrency=1", "--test-concurrency=3");
  return () => run(`test ${item.name}`, "sh", ["-c", command], { cwd: item.path });
});
const checks = [
  ...suites,
  () => run("typecheck", "pnpm", ["typecheck"]),
  () => run("lint", "pnpm", ["lint"]),
  () => run("verify:gate", "pnpm", ["verify:gate"]),
  () => run("test:db:offline", "pnpm", ["test:db:offline"]),
];
const web = join(root, "apps/web");
// A second checkout sets another first port, and its own TEST_ADMIN_DATABASE_URL.
const firstPort = Number(process.env.VERIFY_FIRST_PORT ?? 3110);
const slowest = ["screens.e2e.mjs", "isolation.e2e.mjs"];
const journeys = process.argv.includes("--browser") ? readdirSync(join(web, "e2e")).filter((file) => file.endsWith(".e2e.mjs"))
  .sort((a, b) => Number(slowest.includes(b)) - Number(slowest.includes(a)) || a.localeCompare(b)).map((file, index) => () =>
    run(`browser ${file}`, process.execPath, ["--test", `e2e/${file}`],
      { cwd: web, env: { IRL_FIXTURE_PREBUILT: "true", IRL_E2E_PORT: String(firstPort + index * 2), IRL_E2E_API_PORT: String(firstPort + 1 + index * 2) } })) : [];
await Promise.all([pool(4, checks), pool(3, journeys)]);
finish();
